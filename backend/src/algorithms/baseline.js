/**
 * THUẬT TOÁN BASELINE (ALGORITHM B)
 * Phương pháp so sánh từng giá trị cảm biến tức thời với các ngưỡng cố định độc lập.
 * Nhược điểm: Dễ bị nhiễu tức thời (False Alarm) và tự biến mất cảnh báo ngay khi giá trị rơi xuống ngưỡng.
 */

export class BaselineAlgorithm {
  constructor(config = {}) {
    this.updateConfig(config);
    this.currentState = 'NORMAL';
    this.stateSince = Date.now();
    this.readings = {};
    this.timestamps = {};
  }

  updateConfig(cfg) {
    this.config = {
      baseline_soil_threshold: cfg.baseline_soil_threshold ?? 65.0,
      baseline_tilt_threshold: cfg.baseline_tilt_threshold ?? 2.0,
    };
  }

  processTelemetry({ ts, soil_top, soil_bottom, tilt_delta }) {
    const nowMs = ts ? ts * 1000 : Date.now();
    let nextState = 'NORMAL';
    let transitionReason = 'Các chỉ số nằm dưới ngưỡng cố định';

    for (const [key, value] of Object.entries({ soil_top, soil_bottom, tilt_delta })) {
      if (value === undefined) continue;
      this.readings[key] = Number.isFinite(value) && value >= 0 ? value : null;
      this.timestamps[key] = nowMs;
    }
    const current = {};
    for (const key of ['soil_top', 'soil_bottom', 'tilt_delta']) {
      const age = nowMs - this.timestamps[key];
      current[key] = age >= 0 && age <= 10000 ? this.readings[key] : null;
    }
    const currentTilt = current.tilt_delta ?? 0;
    const currentSoil = Math.max(current.soil_top ?? 0, current.soil_bottom ?? 0);

    if (currentTilt >= this.config.baseline_tilt_threshold) {
      nextState = 'MOVEMENT';
      transitionReason = `Ngưỡng góc nghiêng tức thời (${currentTilt.toFixed(1)}°) vượt ngưỡng cố định (${this.config.baseline_tilt_threshold}°)`;
    } else if (currentSoil >= this.config.baseline_soil_threshold) {
      nextState = 'WATCH';
      transitionReason = `Một lớp đất vượt ngưỡng độ ẩm tức thời (${currentSoil.toFixed(1)}%)`;
    }

    const changed = nextState !== this.currentState;
    if (changed) {
      this.currentState = nextState;
      this.stateSince = nowMs;
    }

    return {
      state: nextState,
      changed,
      reason: transitionReason,
      snapshot: {
        ...current
      }
    };
  }
}
