import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ProposedAlgorithm } from '../src/algorithms/proposed.js';
import { BaselineAlgorithm } from '../src/algorithms/baseline.js';

test('Default movement persistence triggers at 3 seconds, not earlier', () => {
  const proposed = new ProposedAlgorithm({ filter_ema_alpha: 1 });
  const t0 = 1730000000;
  assert.equal(proposed.config.tilt_persistence_sec, 3);
  assert.equal(proposed.processTelemetry({ ts: t0, tilt_delta: 3 }).state, 'NORMAL');
  assert.equal(proposed.processTelemetry({ ts: t0 + 2.9, tilt_delta: 3 }).state, 'NORMAL');
  assert.equal(proposed.processTelemetry({ ts: t0 + 3, tilt_delta: 3 }).state, 'MOVEMENT');
});

test('Baseline triggers False Alarm on 2-second temporary tilt spike, Proposed ignores it', () => {
  const config = {
    tilt_delta_threshold: 2.0,
    tilt_persistence_sec: 6,
    baseline_tilt_threshold: 2.0,
    filter_ema_alpha: 0.5
  };

  const proposed = new ProposedAlgorithm(config);
  const baseline = new BaselineAlgorithm(config);

  const t0 = 1730000000;

  // Normal reading at t=0
  proposed.processTelemetry({ ts: t0, rain_mm_step: 0, soil_top: 20, soil_bottom: 18, tilt_delta: 0.2 });
  baseline.processTelemetry({ ts: t0, rain_mm_step: 0, soil_top: 20, tilt_delta: 0.2 });

  assert.equal(proposed.currentState, 'NORMAL');
  assert.equal(baseline.currentState, 'NORMAL');

  // Spurious spike at t=2s (accidental shock/vibration)
  const resB = baseline.processTelemetry({ ts: t0 + 2, rain_mm_step: 0, soil_top: 20, tilt_delta: 3.5 });
  const resP = proposed.processTelemetry({ ts: t0 + 2, rain_mm_step: 0, soil_top: 20, soil_bottom: 18, tilt_delta: 3.5 });

  // Baseline falsely triggers MOVEMENT immediately
  assert.equal(resB.state, 'MOVEMENT', 'Baseline should immediately trigger MOVEMENT on single spike');

  // Proposed remains NORMAL because persistence (6s) has not been reached
  assert.equal(resP.state, 'NORMAL', 'Proposed should filter out temporary transient spike');
});

test('Proposed Algorithm triggers MOVEMENT on persistent tilt >= 6 seconds and latches', () => {
  const config = {
    tilt_delta_threshold: 2.0,
    tilt_persistence_sec: 6,
    filter_ema_alpha: 1.0 // direct pass for exact math test
  };

  const proposed = new ProposedAlgorithm(config);
  const t0 = 1730000000;

  // t=0s: tilt exceeds threshold
  proposed.processTelemetry({ ts: t0, tilt_delta: 2.5 });
  assert.equal(proposed.currentState, 'NORMAL');

  // t=2s
  proposed.processTelemetry({ ts: t0 + 2, tilt_delta: 2.5 });
  assert.equal(proposed.currentState, 'NORMAL');

  // t=4s
  proposed.processTelemetry({ ts: t0 + 4, tilt_delta: 2.5 });
  assert.equal(proposed.currentState, 'NORMAL');

  // t=6s: Persistence satisfied (6 seconds continuous)
  const res = proposed.processTelemetry({ ts: t0 + 6, tilt_delta: 2.5 });
  assert.equal(res.state, 'MOVEMENT', 'Proposed should transition to MOVEMENT after 6 seconds');
  assert.equal(proposed.isLatched, true, 'Proposed should latch in MOVEMENT');

  // Even if tilt drops to 0 at t=8s, state stays MOVEMENT because of latching!
  const resAfter = proposed.processTelemetry({ ts: t0 + 8, tilt_delta: 0.1 });
  assert.equal(resAfter.state, 'MOVEMENT', 'Proposed must remain latched even when sensor drops');
});

test('Safety Reset Latch enforces safe stabilization duration', () => {
  const config = {
    tilt_delta_threshold: 2.0,
    tilt_persistence_sec: 4,
    safe_open_tilt_threshold: 0.8,
    safe_open_duration_sec: 5,
    filter_ema_alpha: 1.0
  };

  const proposed = new ProposedAlgorithm(config);
  const t0 = Math.floor(Date.now() / 1000);

  // Trigger movement
  proposed.processTelemetry({ ts: t0, tilt_delta: 2.5 });
  proposed.processTelemetry({ ts: t0 + 5, tilt_delta: 2.5 });
  assert.equal(proposed.isLatched, true);

  // Attempting to reset immediately without stabilization
  const resetFail = proposed.resetLatch(false);
  assert.equal(resetFail.ok, false);

  // Simulate force override by admin
  const resetForce = proposed.resetLatch(true);
  assert.equal(resetForce.ok, true);
  assert.equal(proposed.isLatched, false);
  assert.equal(proposed.currentState, 'NORMAL');
});

test('Only valid MPU samples confirm movement and an invalid sample breaks persistence', () => {
  const proposed = new ProposedAlgorithm({
    tilt_delta_threshold: 2.0,
    tilt_persistence_sec: 6,
    filter_ema_alpha: 1.0
  });
  const t0 = 1730000000;
  proposed.processTelemetry({ ts: t0, tilt_delta: 3 });
  assert.equal(proposed.processTelemetry({ ts: t0 + 6, soil_top: 20 }).state, 'NORMAL');
  proposed.processTelemetry({ ts: t0 + 6, tilt_delta: null });
  assert.equal(proposed.processTelemetry({ ts: t0 + 8, tilt_delta: 3 }).state, 'NORMAL');
  proposed.processTelemetry({ ts: t0 + 10, tilt_delta: 3 });
  proposed.processTelemetry({ ts: t0 + 12, tilt_delta: 3 });
  assert.equal(proposed.processTelemetry({ ts: t0 + 14, tilt_delta: 3 }).state, 'MOVEMENT');
});

test('Reset checks the safe-open threshold, waits for stable samples and does not clear the latch during checking', (t) => {
  let now = 1730000000000;
  t.mock.method(Date, 'now', () => now);
  const proposed = new ProposedAlgorithm({ filter_ema_alpha: 1, safe_open_tilt_threshold: 0.8 });
  const sample = (seconds, tilt) => {
    now = 1730000000000 + seconds * 1000;
    return proposed.processTelemetry({ ts: now / 1000, tilt_delta: tilt });
  };
  sample(0, 7);
  sample(6, 7);
  assert.equal(proposed.isLatched, true);
  for (let seconds = 8; seconds <= 28; seconds += 2) sample(seconds, 1);
  assert.equal(proposed.checkReset().ok, false, 'One degree is below the alarm threshold but above the safe-open threshold');
  for (let seconds = 30; seconds <= 40; seconds += 2) sample(seconds, 0.2);
  assert.equal(proposed.checkReset().ok, true);
  assert.equal(proposed.isLatched, true, 'Eligibility checking must not release the latch');
  assert.equal(proposed.resetLatch().ok, true);
  assert.equal(proposed.isLatched, false);
});

test('Reset rejects stale MPU data even after a previously safe interval', (t) => {
  let now = 1730000000000;
  t.mock.method(Date, 'now', () => now);
  const proposed = new ProposedAlgorithm({ filter_ema_alpha: 1 });
  for (let seconds = 0; seconds <= 10; seconds += 2) {
    now = 1730000000000 + seconds * 1000;
    proposed.processTelemetry({ ts: now / 1000, tilt_delta: 0.2 });
  }
  assert.equal(proposed.checkReset().ok, true);
  now += 11000;
  assert.equal(proposed.checkReset().ok, false);
});

test('A confirmed reset clears old filter history without changing the sensor reference', (t) => {
  let now = 1730000000000;
  t.mock.method(Date, 'now', () => now);
  const proposed = new ProposedAlgorithm({ filter_ema_alpha: 0.3 });
  proposed.processTelemetry({ ts: now / 1000, tilt_delta: 7 });
  now += 6000;
  proposed.processTelemetry({ ts: now / 1000, tilt_delta: 7 });
  now += 2000;
  proposed.processTelemetry({ ts: now / 1000, tilt_delta: 1 });
  assert.ok(proposed.emaTiltDelta > 2);
  assert.equal(proposed.resetLatch(true).ok, true);
  assert.equal(proposed.emaTiltDelta, 1, 'Reset keeps the latest measured deviation instead of zeroing it');
  for (let step = 0; step < 15; step++) {
    now += 2000;
    assert.equal(proposed.processTelemetry({ ts: now / 1000, tilt_delta: 1 }).state, 'NORMAL');
  }
});

test('Movement alarm recovers automatically while the barrier remains latched and can alarm again', (t) => {
  let now = 1730000000000;
  t.mock.method(Date, 'now', () => now);
  const proposed = new ProposedAlgorithm({
    filter_ema_alpha: 1,
    movement_clear_tilt_threshold: 1.5,
    movement_clear_duration_sec: 10
  });
  const sample = (seconds, tilt) => {
    now = 1730000000000 + seconds * 1000;
    return proposed.processTelemetry({ ts: now / 1000, tilt_delta: tilt });
  };
  for (let seconds = 0; seconds <= 6; seconds += 2) sample(seconds, 7);
  assert.equal(proposed.currentState, 'MOVEMENT');
  for (let seconds = 8; seconds < 18; seconds += 2) {
    assert.equal(sample(seconds, 1.2).state, 'MOVEMENT');
  }
  const recovered = sample(18, 1.2);
  assert.equal(recovered.state, 'NORMAL');
  assert.equal(recovered.changed, true);
  assert.equal(recovered.snapshot.is_latched, true);
  assert.equal(proposed.isLatched, true, 'Only operator confirmation releases the barrier');
  assert.equal(proposed.checkReset().ok, true);
  for (let seconds = 20; seconds <= 26; seconds += 2) sample(seconds, 7);
  assert.equal(proposed.currentState, 'MOVEMENT', 'A new movement must sound the alarm despite the existing barrier latch');
});

test('Missing or interrupted MPU recovery samples cannot automatically clear movement', () => {
  const proposed = new ProposedAlgorithm({ filter_ema_alpha: 1 });
  const t0 = 1730000000;
  proposed.processTelemetry({ ts: t0, tilt_delta: 7 });
  proposed.processTelemetry({ ts: t0 + 6, tilt_delta: 7 });
  proposed.processTelemetry({ ts: t0 + 8, tilt_delta: 1.2 });
  proposed.processTelemetry({ ts: t0 + 10, tilt_delta: null });
  assert.equal(proposed.processTelemetry({ ts: t0 + 30, soil_top: 10 }).state, 'MOVEMENT');
  assert.equal(proposed.processTelemetry({ ts: t0 + 32, tilt_delta: 1.2 }).state, 'MOVEMENT');
  assert.equal(proposed.isLatched, true);
});

test('Recovered movement returns to WATCH when the existing moisture rule is active', () => {
  const proposed = new ProposedAlgorithm({ filter_ema_alpha: 1 });
  const t0 = 1730000000;
  proposed.processTelemetry({ ts: t0, tilt_delta: 7 });
  proposed.processTelemetry({ ts: t0 + 6, tilt_delta: 7 });
  for (let seconds = 8; seconds <= 18; seconds += 2) {
    proposed.processTelemetry({ ts: t0 + seconds, tilt_delta: 1.2, soil_top: 80, soil_bottom: 80, rain_wet: true });
  }
  assert.equal(proposed.currentState, 'WATCH');
  assert.equal(proposed.isLatched, true);
});

test('WATCH confirms shallow then deep response, survives plateaus and remembers wet context', () => {
  const proposed = new ProposedAlgorithm({ filter_ema_alpha: 1 });
  const sample = (seconds, top, bottom, wet = false) => proposed.processTelemetry({
    ts: 1730000000 + seconds, soil_top: top, soil_bottom: bottom, rain_wet: wet, tilt_delta: 0.1
  });
  sample(0, 10, 10);
  sample(2, 30, 10, true);
  sample(4, 30, 10);
  assert.equal(sample(6, 30, 30).state, 'NORMAL');
  for (let seconds = 8; seconds < 16; seconds += 2) {
    assert.equal(sample(seconds, 30, 30).state, 'NORMAL');
  }
  const watch = sample(16, 30, 30);
  assert.equal(watch.state, 'WATCH');
  assert.equal(watch.snapshot.soil_response_lag_sec, 4);
  assert.equal(proposed.isLatched, false, 'WATCH must not latch the barrier');
  for (let seconds = 18; seconds <= 320; seconds += 2) {
    assert.equal(sample(seconds, 30, 30).state, 'WATCH', 'Plateaus and a dry rain plate must not erase wet-soil conditions');
  }
  assert.equal(proposed.soilBottom.rate, 0);
});

test('One responding layer, short spikes and legacy rain-mm payloads do not trigger WATCH', () => {
  const proposed = new ProposedAlgorithm({ filter_ema_alpha: 1 });
  const sample = (seconds, top, bottom) => proposed.processTelemetry({
    ts: 1730000000 + seconds, soil_top: top, soil_bottom: bottom, rain_wet: true
  });
  sample(0, 10, 10);
  for (let seconds = 2; seconds <= 30; seconds += 2) assert.equal(sample(seconds, 80, 10).state, 'NORMAL');
  assert.equal(sample(32, 80, 80).state, 'NORMAL');
  assert.equal(sample(34, 10, 10).state, 'NORMAL');
  assert.equal(sample(36, 10, 10).snapshot.watch_pending, false);
  const legacy = new ProposedAlgorithm({ filter_ema_alpha: 1 });
  legacy.processTelemetry({ ts: 1730000000, soil_top: 10, soil_bottom: 10 });
  for (let seconds = 2; seconds <= 30; seconds += 2) {
    const result = legacy.processTelemetry({
      ts: 1730000000 + seconds, soil_top: 30, soil_bottom: 30, rain_mm_step: 1000
    });
    assert.equal(result.state, 'NORMAL');
    assert.equal('rain_short_10m' in result.snapshot, false);
  }
});

test('Both high moisture readings can confirm WATCH with a dry YL-83 and recover only after both layers dry', () => {
  const proposed = new ProposedAlgorithm({ filter_ema_alpha: 1 });
  const sample = (seconds, top, bottom) => proposed.processTelemetry({
    ts: 1730000000 + seconds, soil_top: top, soil_bottom: bottom, rain_wet: false
  });
  sample(0, 10, 10);
  for (let seconds = 2; seconds <= 12; seconds += 2) sample(seconds, 80, 80);
  assert.equal(proposed.currentState, 'WATCH');
  for (let seconds = 14; seconds <= 40; seconds += 2) assert.equal(sample(seconds, 10, 80).state, 'WATCH');
  for (let seconds = 42; seconds < 62; seconds += 2) assert.equal(sample(seconds, 10, 10).state, 'WATCH');
  assert.equal(sample(62, 10, 10).state, 'NORMAL');
});

test('A sensor gap or invalid layer interrupts WATCH confirmation and cannot clear an existing WATCH', () => {
  const proposed = new ProposedAlgorithm({ filter_ema_alpha: 1 });
  const sample = (seconds, top, bottom) => proposed.processTelemetry({
    ts: 1730000000 + seconds, soil_top: top, soil_bottom: bottom, rain_wet: true
  });
  sample(0, 10, 10);
  sample(2, 80, 80);
  assert.equal(sample(20, 80, 80).state, 'NORMAL', 'An eighteen-second data gap restarts confirmation');
  sample(22, 80, null);
  for (let seconds = 24; seconds <= 40; seconds += 2) assert.equal(sample(seconds, 80, undefined).state, 'NORMAL');
  for (let seconds = 42; seconds <= 52; seconds += 2) sample(seconds, 80, 80);
  assert.equal(proposed.currentState, 'WATCH');
  for (let seconds = 54; seconds <= 84; seconds += 2) assert.equal(sample(seconds, 10, null).state, 'WATCH');
});

test('Baseline uses both fresh layer readings and keeps movement across interleaved node messages', () => {
  const baseline = new BaselineAlgorithm();
  const t0 = 1730000000;
  assert.equal(baseline.processTelemetry({ ts: t0, soil_top: 80 }).state, 'WATCH');
  assert.equal(baseline.processTelemetry({ ts: t0 + 1, soil_bottom: 10, tilt_delta: 0.1 }).state, 'WATCH');
  assert.equal(baseline.processTelemetry({ ts: t0 + 2, tilt_delta: 3 }).state, 'MOVEMENT');
  assert.equal(baseline.processTelemetry({ ts: t0 + 3, soil_top: 80 }).state, 'MOVEMENT');
  assert.equal(baseline.processTelemetry({ ts: t0 + 4, soil_top: 10, soil_bottom: 80, tilt_delta: 0.1 }).state, 'WATCH');
  assert.equal(baseline.processTelemetry({ ts: t0 + 5, soil_top: 10, soil_bottom: 10, rain_mm_step: 1000 }).state, 'NORMAL');
});
