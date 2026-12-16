import { db, getAllConfig } from '../db/index.js';
import { ProposedAlgorithm } from './proposed.js';
import { BaselineAlgorithm } from './baseline.js';

let proposedAlgo;
let baselineAlgo;
let proposedSnapshot;
let mqttClientInstance = null;
let wsBroadcastFn = null;

export function initAlgorithms(mqttClient, broadcastFn) {
  mqttClientInstance = mqttClient;
  wsBroadcastFn = broadcastFn;

  const config = getAllConfig();
  proposedAlgo = new ProposedAlgorithm(config);
  baselineAlgo = new BaselineAlgorithm(config);
  proposedSnapshot = undefined;
  const runtime = db.prepare('SELECT proposed_state, is_latched FROM runtime_state WHERE id = 1').get();
  proposedAlgo.isLatched = Boolean(runtime?.is_latched);
  if (runtime?.proposed_state === 'MOVEMENT') proposedAlgo.currentState = 'MOVEMENT';
  if (runtime?.proposed_state === 'WATCH') {
    proposedAlgo.currentState = 'WATCH';
    proposedAlgo.watchActive = true;
  }
  if (runtime?.proposed_state === 'WATCH' || runtime?.proposed_state === 'MOVEMENT') {
    const event = db.prepare("SELECT sensor_snapshot FROM alarm_events WHERE algorithm = 'PROPOSED' ORDER BY id DESC LIMIT 1").get();
    if (event?.sensor_snapshot) {
      try {
        const snapshot = JSON.parse(event.sensor_snapshot);
        for (const [key, reading] of [['top', proposedAlgo.soilTop], ['bottom', proposedAlgo.soilBottom]]) {
          const reference = snapshot[`soil_${key}_reference`];
          const since = snapshot[`soil_${key}_response_since`];
          if (Number.isFinite(reference) && reference >= 0 && reference <= 100) reading.reference = reference;
          if (Number.isFinite(since) && since >= 0 && since * 1000 <= Date.now()) reading.respondedAt = since * 1000;
        }
        if (Number.isFinite(snapshot.wet_last_seen_ts)) proposedAlgo.lastWetTs = snapshot.wet_last_seen_ts * 1000;
        if (snapshot.watch_active === true) proposedAlgo.watchActive = true;
      } catch (error) {
        console.warn('[Algorithms] Không đọc được snapshot độ ẩm cũ:', error.message);
      }
    }
  }
  publishNodeState();

  console.log('✔ [Algorithms] Both Proposed (A) and Baseline (B) algorithms initialized.');
}

export function reloadAlgorithmConfig() {
  const config = getAllConfig();
  if (proposedAlgo) proposedAlgo.updateConfig(config);
  if (baselineAlgo) baselineAlgo.updateConfig(config);
  publishNodeState();
  console.log('✔ [Algorithms] Configuration reloaded dynamically from database.');
}

export function getAlgorithmInstances() {
  return { proposedAlgo, baselineAlgo };
}

export function getProposedSnapshot() {
  return proposedSnapshot;
}

export function publishNodeState() {
  if (!mqttClientInstance || !proposedAlgo) return;
  mqttClientInstance.publish('landslide/node_bottom/state', JSON.stringify({
    state: proposedAlgo.currentState,
    barrier_latched: proposedAlgo.isLatched,
    recovery_tilt_threshold: proposedAlgo.config.safe_open_tilt_threshold,
    recovery_duration_sec: proposedAlgo.config.safe_open_duration_sec
  }), { retain: true, qos: 1 });
}

// Called only after a reset command has been acknowledged by the device.
export function publishAlarmReset() {
  const nowSec = Math.floor(Date.now() / 1000);
  proposedSnapshot = {
    ...proposedSnapshot,
    is_latched: false,
    tilt_delta_smoothed: proposedAlgo.emaTiltDelta,
    tilt_exceed_duration_sec: 0
  };
  db.prepare(`
    UPDATE runtime_state SET proposed_state = ?, is_latched = 0,
      proposed_state_since = ?, updated_at = CURRENT_TIMESTAMP WHERE id = 1
  `).run(proposedAlgo.currentState, nowSec);
  publishNodeState();
  wsBroadcastFn?.({
    type: 'ALGORITHM_EVALUATION',
    data: {
      ts: nowSec,
      proposed: { state: proposedAlgo.currentState, changed: true, reason: 'Người vận hành xác nhận mở barie, thiết bị đã phản hồi.', snapshot: proposedSnapshot },
      baseline: { state: baselineAlgo.currentState, changed: false },
      is_latched: false,
      barrier_latched: false
    }
  });
}

// Hàm xử lý telemetry từ MQTT
export function processIncomingTelemetry(data) {
  if (!proposedAlgo || !baselineAlgo) return;

  const nowSec = data.ts || Math.floor(Date.now() / 1000);

  // Lấy scenario tag và control_mode hiện tại từ runtime_state
  const runtime = db.prepare('SELECT active_scenario_tag, control_mode, is_latched FROM runtime_state WHERE id = 1').get() || {
    active_scenario_tag: 'unspecified',
    control_mode: 'AUTO',
    is_latched: 0
  };

  const currentScenario = runtime.active_scenario_tag;
  const controlMode = runtime.control_mode;

  // 1. Chạy thuật toán đề xuất (A)
  const oldProposedState = proposedAlgo.currentState;
  const oldBarrierLatch = proposedAlgo.isLatched;
  const resProposed = proposedAlgo.processTelemetry(data);
  proposedSnapshot = resProposed.snapshot;

  // 2. Chạy thuật toán baseline (B)
  const resBaseline = baselineAlgo.processTelemetry(data);

  // Ghi log chuyển trạng thái cho thuật toán Đề xuất A
  if (resProposed.changed) {
    const isFalseAlarm = (currentScenario === 'dry') ? 0 : (currentScenario === 'movement' && resProposed.state === 'MOVEMENT' ? 1 : null);

    db.prepare(`
      INSERT INTO alarm_events (ts, algorithm, old_state, new_state, reason, sensor_snapshot, scenario_tag, is_valid)
      VALUES (?, 'PROPOSED', ?, ?, ?, ?, ?, ?)
    `).run(
      nowSec,
      oldProposedState,
      resProposed.state,
      resProposed.reason,
      JSON.stringify(resProposed.snapshot),
      currentScenario,
      isFalseAlarm
    );

    console.log(`🚨 [Algorithm A - PROPOSED] State Changed -> ${resProposed.state}: ${resProposed.reason}`);

    // Hành động kích hoạt chấp hành tự động khi có chuyển trạng thái (state transition)
    if (resProposed.state === 'MOVEMENT') {
      db.prepare("UPDATE runtime_state SET led_state = 'RED', buzzer_state = 1 WHERE id = 1").run();
      if (mqttClientInstance) {
        publishNodeState();
        if (controlMode === 'AUTO') {
          db.prepare("UPDATE runtime_state SET barrier_state = 'CLOSED' WHERE id = 1").run();
          const cmdId = 'auto_' + Date.now();
          const cmdPayload = JSON.stringify({
            cmd_id: cmdId,
            action: 'barrier_close',
            value: 'AUTO_TRIGGER_MOVEMENT',
            ts: nowSec
          });
          mqttClientInstance.publish('landslide/node_bottom/cmd', cmdPayload, { qos: 1 });
        }
      }
    } else if (resProposed.state === 'WATCH') {
      db.prepare("UPDATE runtime_state SET led_state = 'YELLOW', buzzer_state = 0 WHERE id = 1").run();
      if (mqttClientInstance) {
        publishNodeState();
      }
    } else if (resProposed.state === 'NORMAL') {
      db.prepare("UPDATE runtime_state SET led_state = 'GREEN', buzzer_state = 0 WHERE id = 1").run();
      if (mqttClientInstance) {
        publishNodeState();
      }
    }
  }

  // Ghi log chuyển trạng thái cho thuật toán Baseline B
  if (resBaseline.changed) {
    const isFalseAlarm = (currentScenario === 'dry') ? 0 : (currentScenario === 'movement' && resBaseline.state === 'MOVEMENT' ? 1 : null);

    db.prepare(`
      INSERT INTO alarm_events (ts, algorithm, old_state, new_state, reason, sensor_snapshot, scenario_tag, is_valid)
      VALUES (?, 'BASELINE', ?, ?, ?, ?, ?, ?)
    `).run(
      nowSec,
      baselineAlgo.currentState === resBaseline.state ? 'PREVIOUS' : 'NORMAL',
      resBaseline.state,
      resBaseline.reason,
      JSON.stringify(resBaseline.snapshot),
      currentScenario,
      isFalseAlarm
    );
  }

  // Cập nhật runtime_state trong DB
  db.prepare(`
    UPDATE runtime_state SET
      proposed_state = ?,
      baseline_state = ?,
      is_latched = ?,
      updated_at = CURRENT_TIMESTAMP
    WHERE id = 1
  `).run(resProposed.state, resBaseline.state, proposedAlgo.isLatched ? 1 : 0);
  if (!resProposed.changed && oldBarrierLatch !== proposedAlgo.isLatched) publishNodeState();

  // Broadcast WebSocket update
  if (wsBroadcastFn) {
    wsBroadcastFn({
      type: 'ALGORITHM_EVALUATION',
      data: {
        ts: nowSec,
        proposed: {
          state: resProposed.state,
          changed: resProposed.changed,
          reason: resProposed.reason,
          snapshot: resProposed.snapshot
        },
        baseline: {
          state: resBaseline.state,
          changed: resBaseline.changed,
          reason: resBaseline.reason,
          snapshot: resBaseline.snapshot
        },
        is_latched: proposedAlgo.isLatched,
        barrier_latched: proposedAlgo.isLatched,
        scenario: currentScenario
      }
    });
  }
}
