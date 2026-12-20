/**
 * Local smartphone sensor utilities (Browser Geolocation API + DeviceMotion API).
 * All rolling movement samples stay STRICTLY IN MEMORY on the device (privacy-first).
 */
import { bearingDegrees, haversineMeters } from './geo';

export function checkSensorSupport() {
  return {
    geolocation: typeof navigator !== 'undefined' && 'geolocation' in navigator,
    deviceMotion: typeof window !== 'undefined' && 'DeviceMotionEvent' in window,
    deviceMotionNeedsPermission:
      typeof window !== 'undefined' &&
      typeof window.DeviceMotionEvent !== 'undefined' &&
      typeof window.DeviceMotionEvent.requestPermission === 'function',
    speechSynthesis: typeof window !== 'undefined' && 'speechSynthesis' in window,
    wakeLock: typeof navigator !== 'undefined' && 'wakeLock' in navigator,
  };
}

export async function requestMotionPermissionIfNeeded() {
  if (
    typeof window !== 'undefined' &&
    window.DeviceMotionEvent &&
    typeof window.DeviceMotionEvent.requestPermission === 'function'
  ) {
    const res = await window.DeviceMotionEvent.requestPermission();
    return res === 'granted';
  }
  return typeof window !== 'undefined' && 'DeviceMotionEvent' in window;
}

/**
 * Local stationary-vehicle & movement-anomaly detector.
 * Processes GPS speed + accelerometer magnitude in a rolling memory buffer.
 */
export class LocalAnomalyDetector {
  constructor({ stationarySpeedKmh = 3.0, stationaryDurationS = 25.0, hardBrakingDropKmh = 18.0 } = {}) {
    this.stationarySpeedKmh = stationarySpeedKmh;
    this.stationaryDurationS = stationaryDurationS;
    this.hardBrakingDropKmh = hardBrakingDropKmh;
    this.samples = []; // rolling 90s buffer — never persisted!
    this.lastFix = null;
    this.lastTriggerMs = 0;
  }

  reset() {
    this.samples = [];
    this.lastFix = null;
    this.lastTriggerMs = 0;
  }

  pushSample({ speedKmh, accelMagMs2 = null, lat = null, lng = null, timestampMs = Date.now() }) {
    let computedSpeedKmh = speedKmh;
    let computedHeading = null;

    if (lat !== null && lng !== null) {
      if (this.lastFix) {
        const dtS = (timestampMs - this.lastFix.timestampMs) / 1000;
        if (dtS >= 0.5 && dtS <= 15) {
          const distM = haversineMeters(this.lastFix.lat, this.lastFix.lng, lat, lng);
          if (computedSpeedKmh === null || computedSpeedKmh === undefined) {
            computedSpeedKmh = (distM / dtS) * 3.6;
          }
          if (distM >= 3) {
            computedHeading = bearingDegrees(this.lastFix.lat, this.lastFix.lng, lat, lng);
          }
        }
      }
      this.lastFix = { lat, lng, timestampMs };
    }

    const safeSpeed = Math.max(0, Math.min(240, Number(computedSpeedKmh ?? 0)));
    this.samples.push({
      timestampS: timestampMs / 1000,
      speedKmh: safeSpeed,
      accelMagMs2: accelMagMs2 !== null ? Number(accelMagMs2) : null,
    });

    // Retain only last 90 seconds in memory
    const cutoff = timestampMs / 1000 - 90;
    while (this.samples.length > 0 && this.samples[0].timestampS < cutoff) {
      this.samples.shift();
    }

    return { speedKmh: safeSpeed, headingDeg: computedHeading, evaluation: this.evaluate(timestampMs) };
  }

  evaluate(nowMs = Date.now()) {
    if (this.samples.length < 2) {
      return {
        isAnomaly: false,
        score: 0,
        stationaryDurationS: 0,
        maxSpeedKmh: this.samples[0]?.speedKmh ?? 0,
        maxSpeedDropKmh: 0,
        peakAccelMs2: 0,
        reasons: ['collecting_samples'],
      };
    }

    const maxSpeedKmh = Math.max(...this.samples.map((s) => s.speedKmh));
    const latest = this.samples[this.samples.length - 1];

    let statStart = null;
    for (let i = this.samples.length - 1; i >= 0; i -= 1) {
      if (this.samples[i].speedKmh <= this.stationarySpeedKmh) {
        statStart = this.samples[i].timestampS;
      } else {
        break;
      }
    }
    const stationaryDurationS = statStart !== null ? Math.max(0, latest.timestampS - statStart) : 0;

    let maxSpeedDropKmh = 0;
    for (let i = 0; i < this.samples.length; i += 1) {
      for (let j = i + 1; j < this.samples.length; j += 1) {
        if (this.samples[j].timestampS - this.samples[i].timestampS > 4.5) break;
        const drop = this.samples[i].speedKmh - this.samples[j].speedKmh;
        if (drop > maxSpeedDropKmh) maxSpeedDropKmh = drop;
      }
    }

    const accels = this.samples.map((s) => s.accelMagMs2).filter((v) => v !== null && !Number.isNaN(v));
    const peakAccelMs2 = accels.length ? Math.max(...accels) : 0;

    const wasMoving = maxSpeedKmh >= 18;
    const isNowStationary = latest.speedKmh <= this.stationarySpeedKmh;
    const hardBraking = maxSpeedDropKmh >= this.hardBrakingDropKmh;
    const impactJolt = peakAccelMs2 >= 16.0;

    let score = 0;
    const reasons = [];

    if (wasMoving && isNowStationary) {
      const stopRatio = Math.min(1, stationaryDurationS / Math.max(1, this.stationaryDurationS));
      score += 0.42 * stopRatio;
      if (stopRatio >= 1) reasons.push('prolonged_stop_after_moving');
      else if (stopRatio >= 0.4) reasons.push('stopped_after_moving');
    }

    if (hardBraking) {
      score += Math.min(0.35, 0.22 + 0.008 * (maxSpeedDropKmh - this.hardBrakingDropKmh));
      reasons.push('hard_braking');
    }

    if (impactJolt) {
      score += Math.min(0.3, 0.2 + 0.015 * (peakAccelMs2 - 16.0));
      reasons.push('impact_jolt');
    }

    score = Math.min(0.99, Math.max(0, Math.round(score * 1000) / 1000));
    const cooldownOk = nowMs - this.lastTriggerMs > 60000;
    const isAnomaly =
      cooldownOk &&
      ((wasMoving && isNowStationary && stationaryDurationS >= this.stationaryDurationS) ||
        (hardBraking && isNowStationary && score >= 0.55) ||
        (impactJolt && isNowStationary));

    if (isAnomaly) {
      this.lastTriggerMs = nowMs;
    }

    return {
      isAnomaly,
      score,
      stationaryDurationS: Math.round(stationaryDurationS * 10) / 10,
      maxSpeedKmh: Math.round(maxSpeedKmh * 10) / 10,
      maxSpeedDropKmh: Math.round(maxSpeedDropKmh * 10) / 10,
      peakAccelMs2: Math.round(peakAccelMs2 * 10) / 10,
      recommendedType: impactJolt ? 'accident' : 'stopped_vehicle',
      recommendedSeverity: impactJolt ? 'critical' : hardBraking ? 'high' : 'medium',
      reasons: reasons.length ? reasons : ['normal_movement'],
    };
  }
}
