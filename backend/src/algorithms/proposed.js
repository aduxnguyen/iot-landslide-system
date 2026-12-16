/**
 * THUẬT TOÁN ĐỀ XUẤT (ALGORITHM A)
 * Kết hợp độ ẩm lớp nông/lớp sâu theo thời gian, lịch sử tấm YL-83 ướt,
 * và xác nhận chuyển động bằng góc MPU. Chốt barie độc lập với cảnh báo.
 */

export class ProposedAlgorithm {
  constructor(config = {}) {
    this.updateConfig(config);

    // Runtime state
    this.currentState = 'NORMAL';
    this.stateSince = Date.now();
    this.isLatched = false;

    // Filters & Histories
    this.soilTop = { ema: null, reference: null, lastTs: null, history: [], rate: 0, rise: 0, active: false, respondedAt: null };
    this.soilBottom = { ema: null, reference: null, lastTs: null, history: [], rate: 0, rise: 0, active: false, respondedAt: null };
    this.emaTiltDelta = null;

    this.lastWetTs = null;
    this.lastRainTs = null;
    this.rainWet = null;
    this.watchActive = false;
    this.watchSince = null;
    this.watchClearSince = null;

    this.tiltExceedStartTime = null;
    this.tiltSafeStartTime = null;
    this.lastTiltTs = null;
    this.lastTiltDelta = null;

  }

  updateConfig(cfg) {
    this.config = {
      soil_derivative_threshold: cfg.soil_derivative_threshold ?? 1.5,
      soil_high_threshold: cfg.soil_high_threshold ?? 65.0,
      soil_deep_high_threshold: cfg.soil_deep_high_threshold ?? 60,
      soil_rise_threshold: cfg.soil_rise_threshold ?? 10,
      soil_watch_hysteresis: cfg.soil_watch_hysteresis ?? 5,
      soil_trend_window_sec: cfg.soil_trend_window_sec ?? 60,
      watch_persistence_sec: cfg.watch_persistence_sec ?? 10,
      watch_clear_persistence_sec: cfg.watch_clear_persistence_sec ?? 20,
      wet_history_window_sec: cfg.wet_history_window_sec ?? 300,
      tilt_delta_threshold: cfg.tilt_delta_threshold ?? 2.0,
      tilt_persistence_sec: cfg.tilt_persistence_sec ?? 3,
      filter_ema_alpha: cfg.filter_ema_alpha ?? 0.3,
      safe_open_tilt_threshold: cfg.movement_clear_tilt_threshold ?? cfg.safe_open_tilt_threshold ?? 1.5,
      safe_open_duration_sec: cfg.movement_clear_duration_sec ?? cfg.safe_open_duration_sec ?? 10,
    };
  }

  updateSoil(reading, value, nowMs, highThreshold) {
    if (value === undefined) return;
    if (!Number.isFinite(value) || value < 0 || value > 100) {
      reading.lastTs = null;
      reading.ema = null;
      reading.history = [];
      reading.active = false;
      reading.respondedAt = null;
      return;
    }
    if (reading.lastTs !== null && nowMs < reading.lastTs) return;
    if (reading.lastTs === null || nowMs - reading.lastTs > 10000) {
      this.watchSince = null;
      this.watchClearSince = null;
      reading.history = [];
      reading.ema = null;
      if (reading.lastTs !== null) reading.respondedAt = null;
    }
    if (reading.reference === null) reading.reference = value;
    reading.ema = reading.ema === null ? value :
      this.config.filter_ema_alpha * value + (1 - this.config.filter_ema_alpha) * reading.ema;
    reading.lastTs = nowMs;
    reading.history = reading.history.filter(point => nowMs - point.ts <= this.config.soil_trend_window_sec * 1000);
    if (reading.history.at(-1)?.ts === nowMs) reading.history.pop();
    reading.history.push({ ts: nowMs, value: reading.ema });
    const first = reading.history[0];
    const minutes = (nowMs - first.ts) / 60000;
    reading.rate = minutes > 0 ? (reading.ema - first.value) / minutes : 0;
    reading.rise = Math.max(0, reading.ema - reading.reference);
    const high = reading.ema >= highThreshold;
    const rising = reading.rise >= this.config.soil_rise_threshold &&
      reading.rate >= this.config.soil_derivative_threshold;
    const holding = reading.respondedAt !== null &&
      (reading.ema >= highThreshold - this.config.soil_watch_hysteresis ||
       reading.rise >= this.config.soil_rise_threshold - this.config.soil_watch_hysteresis);
    reading.active = high || rising || holding;
    if (reading.active && reading.respondedAt === null) reading.respondedAt = nowMs;
    if (!reading.active) reading.respondedAt = null;
  }

  processTelemetry({ ts, rain_wet, soil_top, soil_bottom, tilt_delta, barrier_latched }) {
    const nowMs = ts ? ts * 1000 : Date.now();
    const alpha = this.config.filter_ema_alpha;
    if (barrier_latched === true) this.isLatched = true;

    if (typeof rain_wet === 'boolean') {
      this.rainWet = rain_wet;
      this.lastRainTs = nowMs;
      if (rain_wet) this.lastWetTs = nowMs;
    }
    this.updateSoil(this.soilTop, soil_top, nowMs, this.config.soil_high_threshold);
    this.updateSoil(this.soilBottom, soil_bottom, nowMs, this.config.soil_deep_high_threshold);
    const soilFresh = [this.soilTop, this.soilBottom].every(reading =>
      reading.lastTs !== null && nowMs >= reading.lastTs && nowMs - reading.lastTs <= 10000);
    const wetRecent = this.lastWetTs !== null && nowMs >= this.lastWetTs &&
      nowMs - this.lastWetTs <= this.config.wet_history_window_sec * 1000;
    const bothHigh = this.soilTop.ema >= this.config.soil_high_threshold &&
      this.soilBottom.ema >= this.config.soil_deep_high_threshold;
    const watchCandidate = soilFresh && this.soilTop.active && this.soilBottom.active &&
      (wetRecent || bothHigh);
    if (watchCandidate) {
      if (this.watchSince === null) this.watchSince = nowMs;
      if (nowMs - this.watchSince >= this.config.watch_persistence_sec * 1000) this.watchActive = true;
    } else {
      this.watchSince = null;
    }
    const soilRecovered = soilFresh && !this.soilTop.active && !this.soilBottom.active;
    if (this.watchActive && soilRecovered) {
      if (this.watchClearSince === null) this.watchClearSince = nowMs;
      if (nowMs - this.watchClearSince >= this.config.watch_clear_persistence_sec * 1000) {
        this.watchActive = false;
        this.watchSince = null;
      }
    } else {
      this.watchClearSince = null;
    }

    // 3. Lọc EMA cho độ nghiêng và kiểm tra Persistence (Duy trì vượt ngưỡng)
    let smoothedTiltDelta = this.emaTiltDelta ?? 0;
    const hasValidTilt = Number.isFinite(tilt_delta) && tilt_delta >= 0;
    if (tilt_delta === null || (tilt_delta !== undefined && !hasValidTilt)) {
      this.tiltExceedStartTime = null;
      this.tiltSafeStartTime = null;
      this.lastTiltTs = null;
    }
    if (hasValidTilt) {
      if (this.lastTiltTs !== null && (nowMs - this.lastTiltTs > 10000 || nowMs < this.lastTiltTs)) {
        this.tiltExceedStartTime = null;
        this.tiltSafeStartTime = null;
      }
      this.lastTiltTs = nowMs;
      this.lastTiltDelta = tilt_delta;
      if (this.emaTiltDelta === null) {
        this.emaTiltDelta = tilt_delta;
      } else {
        this.emaTiltDelta = alpha * tilt_delta + (1 - alpha) * this.emaTiltDelta;
      }
      smoothedTiltDelta = this.emaTiltDelta;

      // Kiểm tra duy trì vượt ngưỡng
      if (smoothedTiltDelta >= this.config.tilt_delta_threshold) {
        if (!this.tiltExceedStartTime) {
          this.tiltExceedStartTime = nowMs;
        }
      } else {
        this.tiltExceedStartTime = null;
      }
      if (tilt_delta < this.config.safe_open_tilt_threshold &&
          smoothedTiltDelta < this.config.safe_open_tilt_threshold) {
        if (this.tiltSafeStartTime === null) this.tiltSafeStartTime = nowMs;
      } else {
        this.tiltSafeStartTime = null;
      }
    }

    const tiltDurationSec = this.tiltExceedStartTime ? (nowMs - this.tiltExceedStartTime) / 1000 : 0;
    const safeDurationSec = this.tiltSafeStartTime ? (nowMs - this.tiltSafeStartTime) / 1000 : 0;

    // Snapshot chỉ số hiện tại
    const snapshot = {
      rain_wet: this.lastRainTs !== null && nowMs - this.lastRainTs <= 10000 ? this.rainWet : null,
      wet_recent: wetRecent,
      soil_top: this.soilTop.ema,
      soil_bottom: this.soilBottom.ema,
      soil_derivative: Number(this.soilTop.rate.toFixed(2)),
      soil_bottom_derivative: Number(this.soilBottom.rate.toFixed(2)),
      soil_top_rise: Number(this.soilTop.rise.toFixed(1)),
      soil_bottom_rise: Number(this.soilBottom.rise.toFixed(1)),
      soil_top_reference: this.soilTop.reference,
      soil_bottom_reference: this.soilBottom.reference,
      soil_top_response_since: this.soilTop.respondedAt === null ? null : this.soilTop.respondedAt / 1000,
      soil_bottom_response_since: this.soilBottom.respondedAt === null ? null : this.soilBottom.respondedAt / 1000,
      wet_last_seen_ts: this.lastWetTs === null ? null : this.lastWetTs / 1000,
      watch_active: this.watchActive,
      soil_samples_fresh: soilFresh,
      soil_top_responded: this.soilTop.active,
      soil_bottom_responded: this.soilBottom.active,
      soil_response_lag_sec: this.soilTop.respondedAt !== null &&
        this.soilBottom.respondedAt !== null && this.soilBottom.respondedAt >= this.soilTop.respondedAt
          ? (this.soilBottom.respondedAt - this.soilTop.respondedAt) / 1000 : null,
      watch_pending: !this.watchActive && this.watchSince !== null,
      watch_confirm_duration_sec: this.watchSince !== null ? (nowMs - this.watchSince) / 1000 : 0,
      watch_persistence_sec: this.config.watch_persistence_sec,
      tilt_delta_smoothed: parseFloat(smoothedTiltDelta.toFixed(2)),
      tilt_exceed_duration_sec: parseFloat(tiltDurationSec.toFixed(1)),
      safe_duration_sec: parseFloat(safeDurationSec.toFixed(1)),
      safe_open_tilt_threshold: this.config.safe_open_tilt_threshold,
      safe_open_duration_sec: this.config.safe_open_duration_sec,
      is_latched: this.isLatched
    };

    // 4. Máy trạng thái (State Machine)
    let nextState = this.currentState;
    let transitionReason = '';

    // The movement alarm may recover automatically while the barrier latch remains set.
    if (this.currentState === 'MOVEMENT') {
      const hasRecovered = hasValidTilt && this.tiltSafeStartTime !== null &&
        safeDurationSec >= this.config.safe_open_duration_sec;
      if (!hasRecovered) {
        return {
          state: 'MOVEMENT',
          changed: false,
          reason: 'Chờ góc trở về vùng phục hồi và duy trì đủ thời gian.',
          snapshot
        };
      }
      nextState = 'NORMAL';
      transitionReason = 'Góc đã ổn định trở lại. Barie giữ đóng, chờ người vận hành xác nhận mở.';
    }

    // B. Kiểm tra điều kiện vào MOVEMENT:
    const isMovementTriggered = hasValidTilt && this.tiltExceedStartTime !== null &&
      tiltDurationSec >= this.config.tilt_persistence_sec;
    if (isMovementTriggered) {
      nextState = 'MOVEMENT';
      this.isLatched = true; // Chốt cứng an toàn
      transitionReason = `Phát hiện dịch chuyển đất bền vững: Độ lệch góc nghiêng duy trì ${tiltDurationSec.toFixed(1)}s (>= ${this.config.tilt_persistence_sec}s) với góc ${smoothedTiltDelta.toFixed(1)}°`;
    } 
    // C. WATCH follows the temporal moisture conditions independently of MPU movement.
    else {
      nextState = this.watchActive ? 'WATCH' : 'NORMAL';
      if (this.watchActive) {
        transitionReason = 'Hai lớp đất đáp ứng điều kiện ẩm bất lợi đủ thời gian. Tiếp tục theo dõi chuyển động.';
      } else if (this.currentState === 'WATCH') {
        transitionReason = 'Cả hai lớp đất đã giảm dưới vùng cảnh báo đủ thời gian.';
      }
    }

    const changed = nextState !== this.currentState;
    if (changed) {
      this.currentState = nextState;
      this.stateSince = nowMs;
    }
    snapshot.is_latched = this.isLatched;

    return {
      state: nextState,
      changed,
      reason: transitionReason || `Duy trì trạng thái ${nextState}`,
      snapshot
    };
  }

  // Phương thức reset chốt an toàn (Latch Reset) từ người dùng có thẩm quyền
  checkReset(force = false) {
    const nowMs = Date.now();
    const safeDurationSec = this.tiltSafeStartTime ? (nowMs - this.tiltSafeStartTime) / 1000 : 0;
    const hasFreshTilt = this.lastTiltTs !== null &&
      nowMs >= this.lastTiltTs && nowMs - this.lastTiltTs <= 10000;
    const isSafe = hasFreshTilt && this.lastTiltDelta < this.config.safe_open_tilt_threshold &&
      this.emaTiltDelta < this.config.safe_open_tilt_threshold &&
      safeDurationSec >= this.config.safe_open_duration_sec;

    if (!isSafe && !force) {
      return {
        ok: false,
        msg: `Chưa đủ điều kiện an toàn: góc nghiêng cần duy trì ổn định dưới ${this.config.safe_open_tilt_threshold}° trong ít nhất ${this.config.safe_open_duration_sec}s (hiện tại: ${safeDurationSec.toFixed(1)}s)`
      };
    }

    return { ok: true };
  }

  resetLatch(force = false) {
    const check = this.checkReset(force);
    if (!check.ok) return check;
    const nowMs = Date.now();
    this.isLatched = false;
    if (this.currentState === 'MOVEMENT') this.currentState = 'NORMAL';
    this.stateSince = nowMs;
    this.tiltExceedStartTime = null;
    this.emaTiltDelta = this.lastTiltDelta;

    return {
      ok: true,
      msg: 'Đã giải phóng chốt cảnh báo an toàn. Trạng thái trở về NORMAL.'
    };
  }
}
