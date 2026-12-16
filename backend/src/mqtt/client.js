import mqtt from 'mqtt';
import { db } from '../db/index.js';
import { processIncomingTelemetry } from '../algorithms/index.js';

let client = null;
let broadcastCallback = null;

// Lưu trữ các command đang chờ ACK { cmd_id: { resolve, reject, timer } }
export const pendingCommands = new Map();

// Trạng thái node mới nhất
const nodeHeartbeats = {
  node_top: { lastSeen: 0, status: 'offline', rssi: null },
  node_bottom: { lastSeen: 0, status: 'offline', rssi: null }
};

export function initMqttClient(broadcastFn) {
  broadcastCallback = broadcastFn;

  const host = process.env.MQTT_HOST || '127.0.0.1';
  const port = process.env.MQTT_PORT || 1883;
  const username = process.env.MQTT_USER || 'iot_user';
  const password = process.env.MQTT_PASSWORD || 'iot_secure_pass2026';
  const clientId = process.env.MQTT_CLIENT_ID || 'landslide_server_' + Math.random().toString(16).substring(2, 8);

  console.log(`[MQTT] Connecting to broker at mqtt://${host}:${port} as ${clientId}...`);

  client = mqtt.connect(`mqtt://${host}:${port}`, {
    clientId,
    username,
    password,
    clean: true,
    reconnectPeriod: 2000,
    connectTimeout: 5000
  });

  client.on('connect', () => {
    console.log('✔ [MQTT] Connected successfully to Mosquitto Broker.');

    // Subscribe to all relevant topics
    client.subscribe([
      'landslide/node_top/telemetry',
      'landslide/node_bottom/telemetry',
      'landslide/node_top/status',
      'landslide/node_bottom/status',
      'landslide/node_bottom/cmd_ack'
    ], { qos: 1 }, (err) => {
      if (err) console.error('Subscription error:', err);
      else console.log('✔ [MQTT] Subscribed to telemetry, status, and cmd_ack topics.');
    });
  });

  client.on('message', (topic, payload) => {
    handleIncomingMessage(topic, payload);
  });

  client.on('error', (err) => {
    console.error('[MQTT Client Error]:', err.message);
  });

  client.on('offline', () => {
    console.warn('⚠ [MQTT] Broker connection went offline.');
  });

  // Watchdog kiểm tra node offline (mỗi 3 giây kiểm tra xem quá 6 giây ~ 3 chu kỳ có tin không)
  setInterval(checkNodesOffline, 3000);

  return client;
}

export function getMqttClient() {
  return client;
}

function handleIncomingMessage(topic, payload) {
  const nowSec = Math.floor(Date.now() / 1000);
  console.log(`[MQTT RECV] ${topic}:`, payload.toString().slice(0, 120));

  // 1. Status Topic (Last Will / Online)
  if (topic === 'landslide/node_top/status') {
    const status = payload.toString().trim();
    nodeHeartbeats.node_top.status = status;
    nodeHeartbeats.node_top.lastSeen = nowSec;
    db.prepare('UPDATE runtime_state SET node_top_status = ?, node_top_last_seen = ? WHERE id = 1').run(status, nowSec);
    broadcastStatusUpdate();
    return;
  }

  if (topic === 'landslide/node_bottom/status') {
    const status = payload.toString().trim();
    nodeHeartbeats.node_bottom.status = status;
    nodeHeartbeats.node_bottom.lastSeen = nowSec;
    db.prepare('UPDATE runtime_state SET node_bottom_status = ?, node_bottom_last_seen = ? WHERE id = 1').run(status, nowSec);
    broadcastStatusUpdate();
    return;
  }

  // 2. Command ACK Topic
  if (topic === 'landslide/node_bottom/cmd_ack') {
    try {
      const ack = JSON.parse(payload.toString());
      const pending = pendingCommands.get(ack.cmd_id);
      if (!pending) return; // Ignore retained or late acknowledgements of older commands.
      console.log(`[MQTT] Received CMD_ACK for cmd_id=${ack.cmd_id}:`, ack);

      // Cập nhật Database
      db.prepare(`
        UPDATE control_commands
        SET status = ?, ack_msg = ?, acked_at = CURRENT_TIMESTAMP
        WHERE cmd_id = ?
      `).run(ack.ok === true ? 'acked' : 'failed', ack.msg || 'Không có xác nhận thành công.', ack.cmd_id);

      clearTimeout(pending.timer);
      pendingCommands.delete(ack.cmd_id);
      if (ack.ok !== true) {
        const error = new Error(ack.msg || 'Thiết bị từ chối thực thi lệnh.');
        error.code = 'DEVICE_REJECTED';
        pending.reject(error);
        return;
      }

      // Cập nhật trạng thái phần cứng nếu có gửi kèm trong ACK
      if (ack.state) {
        if (ack.state.barrier) {
          db.prepare('UPDATE runtime_state SET barrier_state = ? WHERE id = 1').run(ack.state.barrier);
        }
        if (ack.state.buzzer !== undefined) {
          db.prepare('UPDATE runtime_state SET buzzer_state = ? WHERE id = 1').run(ack.state.buzzer ? 1 : 0);
        }
        if (ack.state.led) {
          db.prepare('UPDATE runtime_state SET led_state = ? WHERE id = 1').run(ack.state.led);
        }
      }

      // Xóa timer và resolve promise
      pending.resolve({ ok: true, ack });

      // Broadcast thông báo cập nhật lệnh
      if (broadcastCallback) {
        broadcastCallback({
          type: 'CMD_ACK',
          data: ack
        });
      }
    } catch (e) {
      console.error('Error parsing cmd_ack:', e.message);
    }
    return;
  }

  // 3. Telemetry Topics
  try {
    const data = JSON.parse(payload.toString());
    // Use the backend clock for both nodes, including legacy firmware that sends uptime as ts.
    const uptime = data.uptime_sec ?? data.ts;
    const uptimeSec = Number.isInteger(uptime) && uptime >= 0 && uptime <= 4294967 ? uptime : null;

    if (topic === 'landslide/node_top/telemetry') {
      const rainWet = typeof data.rain_wet === 'boolean' ? data.rain_wet : null;
      const soilTop = Number.isFinite(data.soil_top) && data.soil_top >= 0 && data.soil_top <= 100 ? data.soil_top : null;
      const soilTopRaw = Number.isInteger(data.soil_top_raw) && data.soil_top_raw >= 0 && data.soil_top_raw <= 1023 ? data.soil_top_raw : null;
      const rssi = data.rssi ?? null;
      nodeHeartbeats.node_top.lastSeen = nowSec;
      nodeHeartbeats.node_top.status = 'online';
      nodeHeartbeats.node_top.rssi = rssi;

      db.prepare(`
        INSERT INTO telemetry (ts, node_id, rain_mm_step, rain_wet, uptime_sec, soil_top, soil_top_raw, rssi)
        VALUES (?, 'node_top', NULL, ?, ?, ?, ?, ?)
      `).run(nowSec, rainWet === null ? null : Number(rainWet), uptimeSec, soilTop, soilTopRaw, rssi);

      db.prepare("UPDATE runtime_state SET node_top_status = 'online', node_top_last_seen = ? WHERE id = 1").run(nowSec);

      // Gửi vào engine thuật toán
      processIncomingTelemetry({
        ts: nowSec,
        rain_wet: rainWet,
        soil_top: soilTop
      });

      broadcastStatusUpdate();

      if (broadcastCallback) {
        broadcastCallback({
          type: 'TELEMETRY_TOP',
          data: { ts: nowSec, uptime_sec: uptimeSec, rain_wet: rainWet, soil_top: soilTop, soil_top_raw: soilTopRaw, rssi, status: 'online' }
        });
      }
    }

    if (topic === 'landslide/node_bottom/telemetry') {
      nodeHeartbeats.node_bottom.lastSeen = nowSec;
      nodeHeartbeats.node_bottom.status = 'online';
      const rssi = data.rssi ?? null;
      nodeHeartbeats.node_bottom.rssi = rssi;

      const soilBottomValue = data.soil_bottom ?? data.soil;
      const soilBottom = Number.isFinite(soilBottomValue) && soilBottomValue >= 0 && soilBottomValue <= 100 ? soilBottomValue : null;
      const soilBottomRaw = Number.isInteger(data.soil_bottom_raw) && data.soil_bottom_raw >= 0 && data.soil_bottom_raw <= 1023 ? data.soil_bottom_raw : null;
      const tiltX = data.tilt_x ?? data.tx ?? null;
      const tiltY = data.tilt_y ?? data.ty ?? null;
      const tiltDelta = data.tilt_delta ?? data.td ?? null;
      const stateLocal = data.state_local ?? data.st ?? 'NORMAL';
      const barrier = data.barrier ?? data.bar ?? 'OPEN';
      const buzzer = (data.buzzer !== undefined ? data.buzzer : data.bz) ? 1 : 0;
      const led = data.led ?? null;

      db.prepare(`
        INSERT INTO telemetry (ts, node_id, rain_mm_step, uptime_sec, soil_bottom, soil_bottom_raw, tilt_x, tilt_y, tilt_delta, state_local, barrier, buzzer, rssi)
        VALUES (?, 'node_bottom', NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        nowSec,
        uptimeSec,
        soilBottom,
        soilBottomRaw,
        tiltX,
        tiltY,
        tiltDelta,
        stateLocal,
        barrier,
        buzzer,
        rssi
      );

      if (led) {
        db.prepare(`
          UPDATE runtime_state SET
            node_bottom_status = 'online',
            node_bottom_last_seen = ?,
            barrier_state = ?,
            buzzer_state = ?,
            led_state = ?
          WHERE id = 1
        `).run(nowSec, barrier, buzzer, led);
      } else {
        db.prepare(`
          UPDATE runtime_state SET
            node_bottom_status = 'online',
            node_bottom_last_seen = ?,
            barrier_state = ?,
            buzzer_state = ?
          WHERE id = 1
        `).run(nowSec, barrier, buzzer);
      }

      // Gửi vào engine thuật toán
      processIncomingTelemetry({
        ts: nowSec,
        soil_bottom: soilBottom,
        tilt_x: tiltX,
        tilt_y: tiltY,
        tilt_delta: tiltDelta,
        barrier_latched: data.barrier_latched,
        state_local: stateLocal
      });

      broadcastStatusUpdate();

      if (broadcastCallback) {
        broadcastCallback({
          type: 'TELEMETRY_BOTTOM',
          data: {
            ts: nowSec,
            uptime_sec: uptimeSec,
            soil_bottom: soilBottom,
            soil_bottom_raw: soilBottomRaw,
            tilt_x: tiltX,
            tilt_y: tiltY,
            tilt_delta: tiltDelta,
            barrier_latched: data.barrier_latched,
            state_local: stateLocal,
            barrier,
            buzzer: buzzer === 1,
            led: led || 'GREEN',
            rssi,
            status: 'online'
          }
        });
      }
    }
  } catch (err) {
    console.error('Error processing telemetry payload:', err.message);
  }
}

// Watchdog: kiểm tra node không gửi dữ liệu quá 10s (~5 chu kỳ 2s)
function checkNodesOffline() {
  const now = Math.floor(Date.now() / 1000);
  let changed = false;

  if (nodeHeartbeats.node_top.status === 'online' && (now - nodeHeartbeats.node_top.lastSeen > 10)) {
    nodeHeartbeats.node_top.status = 'offline';
    db.prepare("UPDATE runtime_state SET node_top_status = 'offline' WHERE id = 1").run();
    console.warn('⚠ [Watchdog] Node Top offline (no telemetry for > 10s).');
    changed = true;
  }

  if (nodeHeartbeats.node_bottom.status === 'online' && (now - nodeHeartbeats.node_bottom.lastSeen > 10)) {
    nodeHeartbeats.node_bottom.status = 'offline';
    db.prepare("UPDATE runtime_state SET node_bottom_status = 'offline' WHERE id = 1").run();
    console.warn('⚠ [Watchdog] Node Bottom offline (no telemetry for > 10s).');
    changed = true;
  }

  if (changed) {
    broadcastStatusUpdate();
  }
}

function broadcastStatusUpdate() {
  if (broadcastCallback) {
    broadcastCallback({
      type: 'NODE_STATUS',
      data: {
        node_top: nodeHeartbeats.node_top,
        node_bottom: nodeHeartbeats.node_bottom
      }
    });
  }
}
