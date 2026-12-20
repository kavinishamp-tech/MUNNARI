import { useCallback, useEffect, useRef, useState } from 'react';
import {
  CheckCircle2,
  FlaskConical,
  Gauge,
  Play,
  RotateCcw,
  ShieldCheck,
  Square,
  ThumbsUp,
  Trash2,
  Volume2,
  VolumeX,
  Zap,
} from 'lucide-react';
import { ConfidenceMeter } from '../components/ConfidenceMeter';
import { HazardMap } from '../components/HazardMap';
import { DataSourceBadge, SeverityBadge } from '../components/StatusBadge';
import { WarningBanner } from '../components/WarningBanner';
import { useLive } from '../context/LiveContext';
import { api } from '../lib/api';
import {
  computeWarningDistanceLocal,
  formatDistance,
  formatHeading,
  HAZARD_TYPE_LABELS,
  INDIAN_CORRIDOR_PRESETS,
  offsetLatLng,
} from '../lib/geo';
import { speakWarning, stopSpeaking } from '../lib/speech';

export function SimulationPage() {
  const { hazards, publicConfig, dataRevision } = useLive();

  const [corridor, setCorridor] = useState(INDIAN_CORRIDOR_PRESETS[0]);
  const [simType, setSimType] = useState('stopped_vehicle');
  const [simSeverity, setSimSeverity] = useState('high');
  const [simHazard, setSimHazard] = useState(null);

  // Driver B (approaching vehicle) state
  const [driverBDistM, setDriverBDistM] = useState(850);
  const [driverBSpeedKmh, setDriverBSpeedKmh] = useState(80);
  const [driverBHeadingOffset, setDriverBHeadingOffset] = useState(0); // 0 = same direction, 180 = opposite
  const [driverBPos, setDriverBPos] = useState(null);
  const [autoDrive, setAutoDrive] = useState(false);
  const [voiceEnabled, setVoiceEnabled] = useState(true);

  // Evaluation & logs
  const [approachResult, setApproachResult] = useState(null);
  const [warningLog, setWarningLog] = useState([]);
  const [confidenceHistory, setConfidenceHistory] = useState([]);
  const [banner, setBanner] = useState(null);
  const [busy, setBusy] = useState(false);

  const driveTimerRef = useRef(null);

  const simHazards = hazards.filter((h) => h.is_simulation);

  const loadWarningLog = useCallback(async () => {
    try {
      const res = await api.simWarningLog(20);
      setWarningLog(res.events || []);
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    loadWarningLog();
  }, [loadWarningLog, dataRevision]);

  // Keep selected simHazard synced with live WebSocket updates
  useEffect(() => {
    if (!simHazard) {
      if (simHazards.length > 0) setSimHazard(simHazards[0]);
      return;
    }
    const liveMatch = simHazards.find((h) => h.id === simHazard.id);
    if (liveMatch && (liveMatch.confidence !== simHazard.confidence || liveMatch.corroborations !== simHazard.corroborations || liveMatch.clearance_votes !== simHazard.clearance_votes)) {
      setSimHazard(liveMatch);
    }
  }, [simHazards, simHazard]);

  // Compute Driver B's GPS coordinates behind the hazard along the corridor
  const computeDriverB = useCallback(
    (anchorHazard, distM, headingOffset) => {
      const targetLat = anchorHazard ? anchorHazard.lat : corridor.lat;
      const targetLng = anchorHazard ? anchorHazard.lng : corridor.lng;
      const roadHeading = anchorHazard?.heading_deg ?? corridor.headingDeg;
      const approachBearing = (roadHeading + 180) % 360;
      const pos = offsetLatLng(targetLat, targetLng, distM, approachBearing);
      const vehicleHeading = (roadHeading + headingOffset) % 360;
      return { lat: pos.lat, lng: pos.lng, headingDeg: vehicleHeading };
    },
    [corridor]
  );

  useEffect(() => {
    setDriverBPos(computeDriverB(simHazard, driverBDistM, driverBHeadingOffset));
  }, [simHazard, driverBDistM, driverBHeadingOffset, computeDriverB]);

  const recordConfidencePoint = (label, value) => {
    setConfidenceHistory((prev) => [
      { label, value: Math.round(value * 100), ts: new Date().toLocaleTimeString() },
      ...prev,
    ].slice(0, 12));
  };

  // Step 1: Driver A spawns stopped vehicle
  const spawnStoppedVehicle = async (overrideLatLng = null) => {
    setBusy(true);
    setBanner(null);
    try {
      const lat = overrideLatLng?.lat ?? corridor.lat;
      const lng = overrideLatLng?.lng ?? corridor.lng;
      const res = await api.simSpawnStopped({
        lat,
        lng,
        heading_deg: corridor.headingDeg,
        road_name: corridor.roadName,
        hazard_type: simType,
        severity: simSeverity,
        anomaly_score: 0.86,
        description: `Simulated Driver A stopped on ${corridor.label}`,
        ttl_minutes: 30,
        driver_label: 'SIM-DRIVER-A',
      });
      setSimHazard(res.hazard);
      setDriverBDistM(850);
      setApproachResult(null);
      recordConfidencePoint(
        res.action === 'corroborated_duplicate' ? 'Duplicate merged' : 'Driver A reported',
        res.hazard.confidence
      );
      setBanner({
        type: 'success',
        text: `SIMULATION: Driver A reported ${res.action === 'corroborated_duplicate' ? 'corroboration on' : 'new'} hazard #${res.hazard.id} (Confidence ${Math.round(res.hazard.confidence * 100)}%).`,
      });
      return res.hazard;
    } catch (err) {
      setBanner({ type: 'error', text: err.message });
      return null;
    } finally {
      setBusy(false);
    }
  };

  // Step 2: Evaluate Driver B approaching hazard
  const evaluateApproach = useCallback(
    async (distOverride = null, hazardOverride = null) => {
      const activeH = hazardOverride || simHazard;
      const dist = distOverride !== null ? distOverride : driverBDistM;
      const bPos = computeDriverB(activeH, dist, driverBHeadingOffset);
      setDriverBPos(bPos);

      try {
        const res = await api.simApproach({
          lat: bPos.lat,
          lng: bPos.lng,
          speed_kmh: driverBSpeedKmh,
          heading_deg: bPos.headingDeg,
          driver_label: 'SIM-DRIVER-B',
        });
        setApproachResult(res);
        const top = res.matches?.[0];
        if (top && top.is_urgent) {
          loadWarningLog();
          if (voiceEnabled) {
            speakWarning(top.voice_message, {
              key: `sim-h-${top.hazard_id}-${top.alert_level}`,
              priority: top.alert_level === 'CRITICAL' ? 'critical' : 'normal',
              cooldownMs: 7000,
              enabled: voiceEnabled,
            });
          }
        }
        return res;
      } catch (err) {
        setBanner({ type: 'error', text: err.message });
        return null;
      }
    },
    [simHazard, driverBDistM, driverBHeadingOffset, driverBSpeedKmh, computeDriverB, voiceEnabled, loadWarningLog]
  );

  // Auto-drive playback loop
  useEffect(() => {
    if (!autoDrive) {
      if (driveTimerRef.current) {
        clearInterval(driveTimerRef.current);
        driveTimerRef.current = null;
      }
      return;
    }

    const stepDistM = Math.max(25, Math.round((driverBSpeedKmh / 3.6) * 2.2));
    driveTimerRef.current = setInterval(() => {
      setDriverBDistM((prev) => {
        const next = Math.max(40, prev - stepDistM);
        evaluateApproach(next);
        if (next <= 40) {
          setAutoDrive(false);
        }
        return next;
      });
    }, 1100);

    return () => {
      if (driveTimerRef.current) clearInterval(driveTimerRef.current);
    };
  }, [autoDrive, driverBSpeedKmh, evaluateApproach]);

  const handleCorroborate = async () => {
    if (!simHazard) return;
    setBusy(true);
    try {
      const res = await api.simConfirm(simHazard.id, 'SIM-DRIVER-C');
      setSimHazard(res.hazard);
      recordConfidencePoint('Witness C confirmed', res.hazard.confidence);
      setBanner({
        type: 'success',
        text: `SIMULATION: Witness Driver C corroborated hazard #${res.hazard.id}. Confidence rose to ${Math.round(res.hazard.confidence * 100)}%.`,
      });
    } catch (err) {
      setBanner({ type: 'error', text: err.message });
    } finally {
      setBusy(false);
    }
  };

  const handleSimClear = async (force = false) => {
    if (!simHazard) return;
    setBusy(true);
    try {
      const res = await api.simClear(simHazard.id, { driverLabel: 'SIM-DRIVER-D', force });
      recordConfidencePoint(res.cleared ? 'Hazard cleared' : 'Clearance vote', res.hazard.confidence);
      if (res.cleared) {
        setAutoDrive(false);
        setSimHazard(null);
        setApproachResult(null);
        setBanner({
          type: 'info',
          text: `SIMULATION: Hazard #${res.hazard.id} cleared and removed from active approaching driver alerts.`,
        });
      } else {
        setSimHazard(res.hazard);
        setBanner({
          type: 'info',
          text: `SIMULATION: Clearance vote recorded (${res.hazard.clearance_votes}). Confidence dropped to ${Math.round(res.hazard.confidence * 100)}%. Vote again to fully clear.`,
        });
      }
    } catch (err) {
      setBanner({ type: 'error', text: err.message });
    } finally {
      setBusy(false);
    }
  };

  const handleResetAll = async () => {
    setAutoDrive(false);
    stopSpeaking();
    setBusy(true);
    try {
      const res = await api.simReset();
      setSimHazard(null);
      setApproachResult(null);
      setConfidenceHistory([]);
      setWarningLog([]);
      setBanner({
        type: 'info',
        text: `Cleared ${res.deleted_simulation_hazards} simulated hazard(s). Real-world reports were NOT touched.`,
      });
    } catch (err) {
      setBanner({ type: 'error', text: err.message });
    } finally {
      setBusy(false);
    }
  };

  // One-click complete E2E demonstration
  const runFullTwoDriverDemo = async () => {
    setAutoDrive(false);
    const created = await spawnStoppedVehicle();
    if (!created) return;
    setDriverBDistM(155);
    setDriverBHeadingOffset(0);
    setTimeout(async () => {
      await evaluateApproach(155, created);
    }, 350);
  };

  const kin = computeWarningDistanceLocal({
    speedKmh: driverBSpeedKmh,
    reactionTimeS: publicConfig.reaction_time_s,
    brakingDecelMs2: publicConfig.braking_decel_ms2,
    safetyMarginM: publicConfig.safety_margin_m,
    severity: simHazard?.severity || simSeverity,
  });

  const topMatch = approachResult?.matches?.[0] || null;

  return (
    <div className="mx-auto max-w-7xl space-y-5 px-4 py-5">
      {/* Unmistakable SIMULATION warning banner */}
      <div className="rounded-2xl border-2 border-violet-400/70 bg-violet-950/70 p-4">
        <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
          <div className="flex items-start gap-3">
            <FlaskConical className="mt-0.5 h-6 w-6 shrink-0 text-violet-300" />
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-xs font-black uppercase tracking-widest text-violet-200">
                  SIMULATION MODE — DEMONSTRATION ENVIRONMENT
                </span>
                <DataSourceBadge isSimulation />
              </div>
              <p className="mt-0.5 text-xs text-violet-100/80">
                All hazards and approaching vehicles created here are strictly tagged <code className="font-mono text-violet-200">is_simulation = true</code> and isolated from real-world reports.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={runFullTwoDriverDemo}
              disabled={busy}
              className="inline-flex items-center gap-1.5 rounded-xl bg-violet-500 px-4 py-2 text-xs font-bold text-white transition hover:bg-violet-400 disabled:opacity-50"
            >
              <Zap className="h-4 w-4" />
              Run 2-Driver E2E Demo
            </button>
            <button type="button" onClick={handleResetAll} disabled={busy} className="btn-ghost text-xs">
              <Trash2 className="h-3.5 w-3.5" />
              Reset Simulation
            </button>
          </div>
        </div>
      </div>

      {banner && (
        <div
          className={`flex items-center justify-between rounded-xl border px-4 py-2.5 text-sm ${
            banner.type === 'error'
              ? 'border-red-500/50 bg-red-500/15 text-red-200'
              : banner.type === 'success'
              ? 'border-emerald-500/50 bg-emerald-500/15 text-emerald-200'
              : 'border-violet-400/50 bg-violet-500/15 text-violet-100'
          }`}
        >
          <span>{banner.text}</span>
          <button type="button" onClick={() => setBanner(null)} className="text-xs font-bold">
            Dismiss
          </button>
        </div>
      )}

      {/* Live Warning Delivery Banner for Driver B */}
      {topMatch ? (
        <WarningBanner
          match={topMatch}
          voiceEnabled={voiceEnabled}
          onToggleVoice={() => setVoiceEnabled((v) => !v)}
          onSpeakNow={() =>
            speakWarning(topMatch.voice_message, {
              key: `sim-now-${Date.now()}`,
              priority: 'critical',
              cooldownMs: 0,
              enabled: true,
            })
          }
          onConfirm={() => handleCorroborate()}
          onClear={() => handleSimClear(false)}
        />
      ) : approachResult ? (
        <div className="flex items-center gap-2 rounded-xl border border-emerald-500/40 bg-emerald-500/10 px-4 py-3 text-sm text-emerald-200">
          <ShieldCheck className="h-5 w-5" />
          <span>
            No urgent warning triggered for Driver B at {formatDistance(driverBDistM)} ({driverBHeadingOffset === 180 ? 'opposite carriageway filtered out' : 'outside warning horizon'}).
          </span>
        </div>
      ) : null}

      <div className="grid gap-5 lg:grid-cols-3">
        {/* Controls Column */}
        <div className="space-y-4">
          {/* Step 1: Driver A */}
          <div className="panel p-4 space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-black uppercase tracking-wider text-violet-300">
                1. Driver A — Stopped Vehicle
              </h2>
              {simHazard && <span className="font-mono text-[11px] text-slate-400">Active #{simHazard.id}</span>}
            </div>

            <div>
              <label className="label-dark">Indian Highway Corridor</label>
              <select
                value={corridor.id}
                onChange={(e) => {
                  const found = INDIAN_CORRIDOR_PRESETS.find((c) => c.id === e.target.value);
                  if (found) setCorridor(found);
                }}
                className="input-dark text-xs"
              >
                {INDIAN_CORRIDOR_PRESETS.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.label}
                  </option>
                ))}
              </select>
            </div>

            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="label-dark">Hazard Type</label>
                <select value={simType} onChange={(e) => setSimType(e.target.value)} className="input-dark text-xs py-2">
                  <option value="stopped_vehicle">Stopped Vehicle</option>
                  <option value="breakdown">Breakdown</option>
                  <option value="accident">Accident</option>
                  <option value="obstacle">Obstacle</option>
                </select>
              </div>
              <div>
                <label className="label-dark">Severity</label>
                <select value={simSeverity} onChange={(e) => setSimSeverity(e.target.value)} className="input-dark text-xs py-2">
                  <option value="low">Low</option>
                  <option value="medium">Medium</option>
                  <option value="high">High</option>
                  <option value="critical">Critical</option>
                </select>
              </div>
            </div>

            <button
              type="button"
              disabled={busy}
              onClick={() => spawnStoppedVehicle()}
              className="btn-primary w-full text-xs"
            >
              Simulate Driver A Reporting Hazard
            </button>
          </div>

          {/* Step 2: Driver B */}
          <div className="panel p-4 space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-black uppercase tracking-wider text-cyan-300">
                2. Driver B — Approaching Vehicle
              </h2>
              <button
                type="button"
                onClick={() => setVoiceEnabled((v) => !v)}
                className="text-slate-300 hover:text-white"
                title="Toggle voice warning"
              >
                {voiceEnabled ? <Volume2 className="h-4 w-4 text-emerald-400" /> : <VolumeX className="h-4 w-4" />}
              </button>
            </div>

            <div>
              <div className="flex justify-between text-xs mb-1">
                <span className="label-dark mb-0">Speed</span>
                <span className="font-mono font-bold text-cyan-300">{driverBSpeedKmh} km/h</span>
              </div>
              <input
                type="range"
                min="20"
                max="130"
                step="5"
                value={driverBSpeedKmh}
                onChange={(e) => setDriverBSpeedKmh(parseInt(e.target.value, 10))}
                className="w-full accent-cyan-400"
              />
            </div>

            <div>
              <div className="flex justify-between text-xs mb-1">
                <span className="label-dark mb-0">Distance Behind Hazard</span>
                <span className="font-mono font-bold text-amber-300">{formatDistance(driverBDistM)}</span>
              </div>
              <input
                type="range"
                min="40"
                max="1200"
                step="20"
                value={driverBDistM}
                onChange={(e) => setDriverBDistM(parseInt(e.target.value, 10))}
                className="w-full accent-amber-400"
              />
              <div className="mt-1 flex justify-between text-[10px] text-slate-400 font-mono">
                <span>Stop est: {kin.stoppingM}m</span>
                <span>Warn zone: {kin.warningM}m</span>
              </div>
            </div>

            <div>
              <label className="label-dark">Direction Matching Test</label>
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => setDriverBHeadingOffset(0)}
                  className={`rounded-lg border py-1.5 text-[11px] font-bold transition ${
                    driverBHeadingOffset === 0
                      ? 'border-cyan-400 bg-cyan-500/20 text-cyan-200'
                      : 'border-navy-700 bg-navy-950 text-slate-400'
                  }`}
                >
                  Same Carriageway
                </button>
                <button
                  type="button"
                  onClick={() => setDriverBHeadingOffset(180)}
                  className={`rounded-lg border py-1.5 text-[11px] font-bold transition ${
                    driverBHeadingOffset === 180
                      ? 'border-amber-400 bg-amber-500/20 text-amber-200'
                      : 'border-navy-700 bg-navy-950 text-slate-400'
                  }`}
                >
                  Opposite Lane
                </button>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2">
              {!autoDrive ? (
                <button
                  type="button"
                  disabled={!simHazard}
                  onClick={() => {
                    evaluateApproach();
                    setAutoDrive(true);
                  }}
                  className="btn-success text-xs"
                >
                  <Play className="h-3.5 w-3.5 fill-current" />
                  Drive & Warn
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => setAutoDrive(false)}
                  className="btn-danger text-xs"
                >
                  <Square className="h-3.5 w-3.5 fill-current" />
                  Pause Drive
                </button>
              )}
              <button
                type="button"
                disabled={!simHazard}
                onClick={() => evaluateApproach()}
                className="btn-ghost text-xs"
              >
                <Gauge className="h-3.5 w-3.5" />
                Check Now
              </button>
            </div>
          </div>

          {/* Step 3: Confidence & Clearance */}
          <div className="panel p-4 space-y-3">
            <h2 className="text-sm font-black uppercase tracking-wider text-emerald-300">
              3. Confidence & Clearance
            </h2>
            {simHazard ? (
              <>
                <div className="panel-muted p-3 space-y-1.5">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-bold text-white">
                      #{simHazard.id} {HAZARD_TYPE_LABELS[simHazard.hazard_type]}
                    </span>
                    <SeverityBadge severity={simHazard.severity} />
                  </div>
                  <ConfidenceMeter confidence={simHazard.confidence} />
                  <div className="flex justify-between text-[11px] text-slate-400">
                    <span>Corroborations: <b className="text-slate-200">{simHazard.corroborations}</b></span>
                    <span>Clear votes: <b className="text-slate-200">{simHazard.clearance_votes}</b></span>
                  </div>
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <button type="button" disabled={busy} onClick={handleCorroborate} className="btn-ghost text-xs">
                    <ThumbsUp className="h-3.5 w-3.5 text-emerald-400" />
                    Witness Confirm
                  </button>
                  <button type="button" disabled={busy} onClick={() => handleSimClear(false)} className="btn-ghost text-xs">
                    <CheckCircle2 className="h-3.5 w-3.5 text-amber-400" />
                    Vote Clear
                  </button>
                </div>
                <button type="button" disabled={busy} onClick={() => handleSimClear(true)} className="btn-success w-full text-xs">
                  Force Clear Hazard
                </button>
              </>
            ) : (
              <p className="text-xs text-slate-400">
                Spawn a simulated stopped vehicle in Step 1 to test corroboration, confidence decay, and clearance voting.
              </p>
            )}
          </div>
        </div>

        {/* Right 2 cols: Live Dual-Vehicle Map + Confidence & Warning Logs */}
        <div className="space-y-4 lg:col-span-2">
          <div className="panel p-3">
            <div className="mb-2 flex items-center justify-between px-1 text-xs">
              <span className="font-bold uppercase tracking-wider text-slate-200">
                Live Simulation Map — Click map to place Driver A hazard
              </span>
              <span className="font-mono text-[11px] text-slate-400">
                Corridor heading: {formatHeading(corridor.headingDeg)}
              </span>
            </div>
            <HazardMap
              hazards={simHazards}
              center={[corridor.lat, corridor.lng]}
              zoom={14}
              heightClass="h-[410px]"
              secondaryVehicles={
                driverBPos
                  ? [
                      {
                        lat: driverBPos.lat,
                        lng: driverBPos.lng,
                        headingDeg: driverBPos.headingDeg,
                        color: '#22D3EE',
                        label: `DRIVER B (${driverBSpeedKmh} km/h)`,
                        warningRadiusM: kin.warningM,
                      },
                    ]
                  : []
              }
              onMapClick={({ lat, lng }) => spawnStoppedVehicle({ lat, lng })}
            />
          </div>

          <div className="grid gap-4 md:grid-cols-2">
            {/* Confidence Score History */}
            <div className="panel p-4">
              <div className="mb-2.5 flex items-center justify-between">
                <h3 className="text-xs font-bold uppercase tracking-wider text-white">
                  Confidence Score Timeline
                </h3>
                <RotateCcw className="h-3.5 w-3.5 text-slate-500" />
              </div>
              {confidenceHistory.length === 0 ? (
                <p className="text-xs text-slate-500">Spawn, confirm, or clear a hazard to observe score changes.</p>
              ) : (
                <div className="space-y-2 max-h-48 overflow-y-auto pr-1">
                  {confidenceHistory.map((item, idx) => (
                    <div key={idx} className="panel-muted flex items-center justify-between px-3 py-2 text-xs">
                      <div>
                        <div className="font-semibold text-slate-200">{item.label}</div>
                        <div className="font-mono text-[10px] text-slate-500">{item.ts}</div>
                      </div>
                      <span
                        className={`font-mono text-sm font-black ${
                          item.value >= 75 ? 'text-emerald-300' : item.value >= 50 ? 'text-amber-300' : 'text-red-300'
                        }`}
                      >
                        {item.value}%
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Warning Delivery Log */}
            <div className="panel p-4">
              <h3 className="mb-2.5 text-xs font-bold uppercase tracking-wider text-white">
                Warning Delivery Log ({warningLog.length})
              </h3>
              {warningLog.length === 0 ? (
                <p className="text-xs text-slate-500">
                  Drive Driver B into the warning zone to record real-time warning delivery.
                </p>
              ) : (
                <div className="space-y-2 max-h-48 overflow-y-auto pr-1">
                  {warningLog.map((w) => (
                    <div key={w.id} className="panel-muted px-3 py-2 text-xs">
                      <div className="flex items-center justify-between">
                        <span className="font-bold text-cyan-300">{w.recipient_tag}</span>
                        <span className="font-mono text-[10px] text-amber-300">
                          {formatDistance(w.distance_m)} / {formatDistance(w.warning_distance_m)}
                        </span>
                      </div>
                      <div className="mt-0.5 text-[11px] text-slate-400">
                        Hazard #{w.hazard_id} · {w.speed_kmh} km/h · {w.direction_match}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
