import mqtt from 'mqtt';
import dotenv from 'dotenv';

dotenv.config();

const BROKER_HOST = process.env.MQTT_HOST || '127.0.0.1';
const BROKER_PORT = process.env.MQTT_PORT || 1883;
const BROKER_USER = process.env.MQTT_USER || 'iot_user';
const BROKER_PASS = process.env.MQTT_PASSWORD || 'iot_secure_pass2026';

console.log('=====================================================');
console.log('  LANDSLIDE IoT SYSTEM - VIRTUAL HARDWARE SIMULATOR  ');
console.log('=====================================================');
console.log(`Connecting to MQTT Broker at ${BROKER_HOST}:${BROKER_PORT}...`);

// CLI Argument parsing
const args = process.argv.slice(2);
let currentScenario = 'dry'; // 'dry' | 'soaking' | 'movement' | 'auto_cycle'
const scenarioArgIndex = args.indexOf('--scenario');
if (scenarioArgIndex !== -1 && args[scenarioArgIndex + 1]) {
  currentScenario = args[scenarioArgIndex + 1].toLowerCase();
}

console.log(`[Simulator] Active Scenario: ${currentScenario.toUpperCase()}`);

// Internal Virtual Hardware State
const hwState = {
  barrier: 'OPEN',      // 'OPEN' | 'CLOSED'
  buzzer: false,
  led: 'GREEN',         // 'GREEN' | 'YELLOW' | 'RED' | 'OFF'
  mode: 'AUTO',         // 'AUTO' | 'MANUAL'
  local_alarm_latched: false,
  movement_active: false,
  system_state: 'NORMAL'
};

// Simulated Physics State
let stepCount = 0;
let rainWet = false;
let soilTop = 18.0;
let soilBottom = 16.0;
let tiltX = 0.5;
let tiltY = -0.2;
let tiltDelta = 0.1;
let recoveryTiltThreshold = 1.5;
let recoveryDurationMs = 10000;
let tiltExceedSince = null;
let tiltRecoverySince = null;

// MQTT Clients for Node Top and Node Bottom
const clientTop = mqtt.connect(`mqtt://${BROKER_HOST}:${BROKER_PORT}`, {
  clientId: 'esp8266_sim_node_top',
  username: BROKER_USER,
  password: BROKER_PASS,
  will: {
    topic: 'landslide/node_top/status',
    payload: 'offline',
    qos: 1,
    retain: true
  }
});

const clientBottom = mqtt.connect(`mqtt://${BROKER_HOST}:${BROKER_PORT}`, {
  clientId: 'esp8266_sim_node_bottom',
  username: BROKER_USER,
  password: BROKER_PASS,
  will: {
    topic: 'landslide/node_bottom/status',
    payload: 'offline',
    qos: 1,
    retain: true
  }
});

// Setup Node Top
clientTop.on('connect', () => {
  console.log('✔ Node Top (ESP #1) connected to broker.');
  clientTop.publish('landslide/node_top/status', 'online', { retain: true, qos: 1 });
});

// Setup Node Bottom
clientBottom.on('connect', () => {
  console.log('✔ Node Bottom (ESP #2) connected to broker.');
  clientBottom.publish('landslide/node_bottom/status', 'online', { retain: true, qos: 1 });

  // Subscribe to commands and desired states
  clientBottom.subscribe('landslide/node_bottom/cmd', { qos: 1 });
  clientBottom.subscribe('landslide/node_bottom/state', { qos: 1 });
});

// Handle Commands from Server / Web Dashboard
clientBottom.on('message', (topic, message) => {
  if (topic === 'landslide/node_bottom/state') {
    let desiredState = message.toString();
    if (desiredState.startsWith('{')) {
      const desired = JSON.parse(desiredState);
      desiredState = desired.state;
      recoveryTiltThreshold = desired.recovery_tilt_threshold ?? recoveryTiltThreshold;
      recoveryDurationMs = (desired.recovery_duration_sec ?? recoveryDurationMs / 1000) * 1000;
      if (desired.barrier_latched) {
        hwState.local_alarm_latched = true;
        if (hwState.mode === 'AUTO') hwState.barrier = 'CLOSED';
      }
    }
    console.log(`[Node Bottom] Server pushed state: ${desiredState}`);

    // Chỉ đổi LED và Còi khi CHUYỂN TRẠNG THÁI
    // Khi giữ nguyên trạng thái: không tắt đèn và không ghi đè trạng thái tắt còi thủ công
    if (desiredState !== hwState.system_state) {
      console.log(`🔄 [State Transition] ${hwState.system_state} -> ${desiredState}`);
      hwState.system_state = desiredState;

      if (desiredState === 'NORMAL') {
        hwState.led = 'GREEN';
        hwState.buzzer = false;
        hwState.movement_active = false;
      } else if (desiredState === 'WATCH') {
        hwState.led = 'YELLOW';
        hwState.buzzer = false;
        hwState.movement_active = false;
      } else if (desiredState === 'MOVEMENT') {
        hwState.led = 'RED';
        hwState.buzzer = true;
        hwState.local_alarm_latched = true;
        hwState.movement_active = true;
        if (hwState.mode === 'AUTO') {
          hwState.barrier = 'CLOSED';
        }
      }
    }
    return;
  }

  if (topic === 'landslide/node_bottom/cmd') {
    try {
      const cmd = JSON.parse(message.toString());
      console.log(`[Node Bottom] Received command:`, cmd);

      let ok = true;
      let msg = '';

      switch (cmd.action) {
        case 'barrier_close':
          hwState.barrier = 'CLOSED';
          msg = 'Barie đã hạ xuống đóng đường';
          break;
        case 'barrier_open':
          hwState.barrier = 'OPEN';
          hwState.local_alarm_latched = false;
          hwState.movement_active = false;
          tiltExceedSince = null;
          msg = 'Barie đã nâng lên mở đường';
          break;
        case 'buzzer_on':
          hwState.buzzer = true;
          msg = 'Đã bật còi báo động';
          break;
        case 'buzzer_mute':
        case 'buzzer_off':
          hwState.buzzer = false;
          msg = 'Đã tắt còi báo';
          break;
        case 'set_led':
          hwState.led = cmd.value || 'OFF';
          msg = `Đã chọn đèn LED: ${hwState.led}`;
          break;
        case 'reset_alarm':
          hwState.barrier = 'OPEN';
          hwState.buzzer = false;
          hwState.local_alarm_latched = false;
          hwState.movement_active = false;
          tiltExceedSince = null;
          hwState.led = 'GREEN';
          hwState.system_state = 'NORMAL';
          msg = 'Đã reset toàn bộ cảnh báo an toàn';
          break;
        case 'set_led_test':
          hwState.led = cmd.value || 'TEST';
          msg = `Đã test LED: ${hwState.led}`;
          break;
        case 'set_mode':
          hwState.mode = cmd.value === 'MANUAL' ? 'MANUAL' : 'AUTO';
          msg = `Chế độ chuyển sang ${hwState.mode}`;
          break;
        default:
          ok = false;
          msg = `Lệnh không hỗ trợ: ${cmd.action}`;
      }

      // Publish ACK to server
      const ackPayload = JSON.stringify({
        cmd_id: cmd.cmd_id,
        ok,
        msg,
        state: { ...hwState },
        ts: Math.floor(Date.now() / 1000)
      });

      clientBottom.publish('landslide/node_bottom/cmd_ack', ackPayload, { qos: 1 });
      console.log(`[Node Bottom] Sent ACK for cmd_id=${cmd.cmd_id}`);
    } catch (err) {
      console.error('Error handling command:', err.message);
    }
  }
});

// Physics simulation loop (runs every 2 seconds as specified in prompt)
setInterval(() => {
  stepCount++;

  // Auto cycle scenario logic
  if (currentScenario === 'auto_cycle') {
    const cycle = stepCount % 120; // 120 steps * 2s = 240s cycle
    if (cycle < 20) {
      // 0-40s: Dry
      simulatePhysics('dry');
    } else if (cycle < 95) {
      // 40-190s: Soaking, allowing the deep layer and WATCH confirmation to respond.
      simulatePhysics('soaking');
    } else {
      // 190-240s: Movement
      simulatePhysics('movement');
    }
  } else {
    simulatePhysics(currentScenario);
  }

  const nowMs = Date.now();
  if (tiltDelta >= 2.5) {
    if (tiltExceedSince === null) tiltExceedSince = nowMs;
  } else {
    tiltExceedSince = null;
  }
  if (tiltExceedSince !== null && nowMs - tiltExceedSince >= 6000 && !hwState.movement_active) {
    if (hwState.mode === 'AUTO') hwState.barrier = 'CLOSED';
    hwState.buzzer = true;
    hwState.led = 'RED';
    hwState.local_alarm_latched = true;
    hwState.movement_active = true;
    hwState.system_state = 'MOVEMENT';
  }
  if (tiltDelta < recoveryTiltThreshold) {
    if (tiltRecoverySince === null) tiltRecoverySince = nowMs;
  } else {
    tiltRecoverySince = null;
  }
  if (hwState.movement_active && tiltRecoverySince !== null && nowMs - tiltRecoverySince >= recoveryDurationMs) {
    hwState.movement_active = false;
    hwState.buzzer = false;
    hwState.system_state = 'NORMAL';
    hwState.led = 'GREEN';
  }
  const stateLocal = hwState.movement_active ? 'MOVEMENT' : hwState.system_state;

  // 1. Publish Node Top Telemetry
  const topPayload = JSON.stringify({
    rain_wet: rainWet,
    soil_top: parseFloat(soilTop.toFixed(1)),
    soil_top_raw: Math.round(1000 - soilTop * 6.5),
    rssi: -58 + Math.floor(Math.random() * 5)
  });
  clientTop.publish('landslide/node_top/telemetry', topPayload, { qos: 0 });

  // 2. Publish Node Bottom Telemetry
  const bottomPayload = JSON.stringify({
    soil_bottom: parseFloat(soilBottom.toFixed(1)),
    soil_bottom_raw: Math.round(1000 - soilBottom * 6.5),
    tilt_x: parseFloat(tiltX.toFixed(2)),
    tilt_y: parseFloat(tiltY.toFixed(2)),
    tilt_delta: parseFloat(tiltDelta.toFixed(2)),
    state_local: stateLocal,
    barrier: hwState.barrier,
    barrier_latched: hwState.local_alarm_latched,
    buzzer: hwState.buzzer,
    led: hwState.led,
    rssi: -62 + Math.floor(Math.random() * 6)
  });
  clientBottom.publish('landslide/node_bottom/telemetry', bottomPayload, { qos: 0 });

  console.log(`[Step ${stepCount} - ${currentScenario.toUpperCase()}] Top: Soil=${soilTop.toFixed(1)}% RainPlate=${rainWet ? 'WET' : 'DRY'} | Bottom: Soil=${soilBottom.toFixed(1)}% TiltΔ=${tiltDelta.toFixed(2)}° Barrier=${hwState.barrier} LocalState=${stateLocal}`);
}, 2000);

function simulatePhysics(scenario) {
  const noise = (min, max) => (Math.random() * (max - min) + min);

  if (scenario === 'dry') {
    rainWet = false;
    soilTop = Math.max(12.0, soilTop - 0.2 + noise(-0.1, 0.1));
    soilBottom = Math.max(10.0, soilBottom - 0.1 + noise(-0.1, 0.1));
    tiltX = 0.5 + noise(-0.05, 0.05);
    tiltY = -0.2 + noise(-0.05, 0.05);
    tiltDelta = Math.abs(noise(0.02, 0.15));
  } else if (scenario === 'soaking') {
    // Rain is falling, water starts infiltrating top first, then bottom
    rainWet = true;

    soilTop = Math.min(85.0, soilTop + noise(0.4, 0.9));
    // Water percolates to bottom with some lag
    if (soilTop > 35.0) {
      soilBottom = Math.min(78.0, soilBottom + noise(0.3, 0.7));
    }
    // Soil settles slightly but no structural failure yet
    tiltX = 0.6 + noise(-0.1, 0.1);
    tiltY = -0.3 + noise(-0.1, 0.1);
    tiltDelta = Math.abs(noise(0.1, 0.4));
  } else if (scenario === 'movement') {
    // Heavy rain, soil saturated, slope shifting!
    rainWet = true;
    soilTop = Math.min(95.0, soilTop + noise(0.2, 0.5));
    soilBottom = Math.min(92.0, soilBottom + noise(0.3, 0.6));

    // Severe tilt shifts
    tiltX += noise(0.4, 1.2);
    tiltY += noise(0.3, 0.9);
    tiltDelta = Math.sqrt(tiltX * tiltX + tiltY * tiltY) + noise(1.5, 3.5);
  }
}

// Graceful exit
process.on('SIGINT', () => {
  console.log('\nShutting down virtual nodes...');
  clientTop.publish('landslide/node_top/status', 'offline', { retain: true, qos: 1 });
  clientBottom.publish('landslide/node_bottom/status', 'offline', { retain: true, qos: 1 });
  setTimeout(() => {
    clientTop.end();
    clientBottom.end();
    process.exit(0);
  }, 500);
});
