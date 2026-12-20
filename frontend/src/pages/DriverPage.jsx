import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Compass,
  History,
  Lock,
  MapPin,
  Play,
  Shield,
  Smartphone,
  Square,
  Trash2,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { ConfidenceMeter } from '../components/ConfidenceMeter';
import { HazardMap } from '../components/HazardMap';
import { DataSourceBadge, HazardStatusBadge, SeverityBadge } from '../components/StatusBadge';
import { WarningBanner } from '../components/WarningBanner';
import { useAuth } from '../context/AuthContext';
import { useLive } from '../context/LiveContext';
import { api } from '../lib/api';
import {
  computeWarningDistanceLocal,
  formatDistance,
  formatHeading,
  HAZARD_TYPE_LABELS,
} from '../lib/geo';
import {
  checkSensorSupport,
  LocalAnomalyDetector,
  requestMotionPermissionIfNeeded,
} from '../lib/sensors';
import { speakWarning, stopSpeaking } from '../lib/speech';

export function DriverPage({ onRequireAuth }) {
  const { user, updatePrivacy, deleteAccount } = useAuth();
  const { hazards, publicConfig, refreshHazards, dataRevision } = useLive();

  const [subTab, setSubTab] = useState('drive'); // drive | history | privacy
  const [journeyActive, setJourneyActive] = useState(false);
  const [includeSimAlerts, setIncludeSimAlerts] = useState(true);

  // Location & sensor state (strictly local memory!)
  const [sensorSupport] = useState(() => checkSensorSupport());
  const [locationPerm, setLocationPerm] = useState('unknown'); // granted | prompt | denied | unsupported | unknown
  const [motionStatus, setMotionStatus] = useState('idle'); // idle | active | denied | unsupported
  const [gpsError, setGpsError] = useState(null);
  const [currentPos, setCurrentPos] = useState(null); // { lat, lng, accuracy, speedKmh, headingDeg }
  const [peakAccel, setPeakAccel] = useState(0);
  const [anomalyState, setAnomalyState] = useState({ score: 0, stationaryDurationS: 0, reasons: ['idle'] });
  const [pendingAnomaly, setPendingAnomaly] = useState(null);

  // Nearby matches & voice
  const [matches, setMatches] = useState([]);
  const [voiceEnabled, setVoiceEnabled] = useState(true);
  const [lastPingMs, setLastPingMs] = useState(0);

  // Manual report form
  const [reportType, setReportType] = useState('stopped_vehicle');
  const [reportSeverity, setReportSeverity] = useState('high');
  const [reportRoad, setReportRoad] = useState('');
  const [reportDesc, setReportDesc] = useState('');
  const [manualLat, setManualLat] = useState('');
  const [manualLng, setManualLng] = useState('');
  const [reportBusy, setReportBusy] = useState(false);
  const [feedback, setFeedback] = useState(null);

  // History
  const [history, setHistory] = useState([]);
  const [historyLoading, setHistoryLoading] = useState(false);

  // Privacy form state synced to user
  const [privacyBusy, setPrivacyBusy] = useState(false);
  const [deleteConfirm, setDeleteConfirm] = useState(false);

  const watchIdRef = useRef(null);
  const detectorRef = useRef(new LocalAnomalyDetector());
  const lastPingRef = useRef(0);
  const wakeLockRef = useRef(null);

  // Sync voice preference & detector thresholds
  useEffect(() => {
    if (user) {
      setVoiceEnabled(Boolean(user.voice_warnings_enabled));
    }
  }, [user]);

  useEffect(() => {
    detectorRef.current.stationarySpeedKmh = publicConfig.stationary_speed_kmh ?? 3.0;
    detectorRef.current.stationaryDurationS = publicConfig.stationary_duration_s ?? 25.0;
  }, [publicConfig]);

  // Query browser location permission state
  useEffect(() => {
    if (!sensorSupport.geolocation) {
      setLocationPerm('unsupported');
      return;
    }
    if (navigator.permissions?.query) {
      navigator.permissions
        .query({ name: 'geolocation' })
        .then((perm) => {
          setLocationPerm(perm.state);
          perm.onchange = () => setLocationPerm(perm.state);
        })
        .catch(() => setLocationPerm('prompt'));
    } else {
      setLocationPerm('prompt');
    }
  }, [sensorSupport.geolocation]);

  // Fetch user's hazard history
  const loadHistory = useCallback(async () => {
    if (!user) {
      setHistory([]);
      return;
    }
    setHistoryLoading(true);
    try {
      const res = await api.myHistory();
      setHistory(res.history || []);
    } catch (err) {
      setFeedback({ type: 'error', text: err.message });
    } finally {
      setHistoryLoading(false);
    }
  }, [user]);

  useEffect(() => {
    if (subTab === 'history') loadHistory();
  }, [subTab, dataRevision, loadHistory]);

  // Ephemeral ping to match nearby hazards (server never stores driver track!)
  const runHazardMatch = useCallback(
    async (pos) => {
      if (!pos) return;
      if (user && !user.location_sharing_enabled) {
        setMatches([]);
        return;
      }
      try {
        const res = await api.driverPing({
          lat: pos.lat,
          lng: pos.lng,
          speed_kmh: pos.speedKmh || 0,
          heading_deg: pos.headingDeg ?? null,
          include_simulation: includeSimAlerts,
          log_warning_events: true,
        });
        const newMatches = res.matches || [];
        setMatches(newMatches);
        setLastPingMs(Date.now());

        const top = newMatches[0];
        if (top && top.is_urgent && voiceEnabled) {
          speakWarning(top.voice_message, {
            key: `hazard-${top.hazard_id}`,
            priority: top.alert_level === 'CRITICAL' ? 'critical' : 'normal',
            cooldownMs: top.alert_level === 'CRITICAL' ? 8000 : 16000,
            enabled: voiceEnabled,
          });
        }
      } catch {
        // fail gracefully on transient network issue
      }
    },
    [user, includeSimAlerts, voiceEnabled]
  );

  const stopJourney = useCallback(() => {
    setJourneyActive(false);
    if (watchIdRef.current !== null && navigator.geolocation) {
      navigator.geolocation.clearWatch(watchIdRef.current);
      watchIdRef.current = null;
    }
    if (wakeLockRef.current) {
      wakeLockRef.current.release().catch(() => {});
      wakeLockRef.current = null;
    }
    stopSpeaking();
    detectorRef.current.reset();
    setMotionStatus('idle');
    setFeedback({ type: 'info', text: 'Journey ended. No GPS trail was saved to the server.' });
  }, []);

  // DeviceMotion listener during active journey
  useEffect(() => {
    if (!journeyActive || !sensorSupport.deviceMotion) return;
    if (user && !user.auto_detect_enabled) return;

    const onMotion = (evt) => {
      const acc = evt.acceleration || evt.accelerationIncludingGravity;
      if (!acc) return;
      const mag = Math.sqrt((acc.x || 0) ** 2 + (acc.y || 0) ** 2 + (acc.z || 0) ** 2);
      // Subtract approx gravity if using accelerationIncludingGravity
      const linearMag = evt.acceleration ? mag : Math.max(0, Math.abs(mag - 9.81));
      setPeakAccel((prev) => Math.max(prev * 0.92, Math.round(linearMag * 10) / 10));
      if (linearMag >= 3.0) {
        const res = detectorRef.current.pushSample({
          speedKmh: currentPos?.speedKmh ?? 0,
          accelMagMs2: linearMag,
        });
        setAnomalyState(res.evaluation);
        if (res.evaluation.isAnomaly) {
          setPendingAnomaly(res.evaluation);
        }
      }
    };

    window.addEventListener('devicemotion', onMotion);
    return () => window.removeEventListener('devicemotion', onMotion);
  }, [journeyActive, sensorSupport.deviceMotion, user, currentPos?.speedKmh]);

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      if (watchIdRef.current !== null && navigator.geolocation) {
        navigator.geolocation.clearWatch(watchIdRef.current);
      }
      if (wakeLockRef.current) {
        wakeLockRef.current.release().catch(() => {});
      }
    };
  }, []);

  const requestLocationOnce = () => {
    setGpsError(null);
    if (!sensorSupport.geolocation) {
      setLocationPerm('unsupported');
      setGpsError('Geolocation is not supported by this browser.');
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (position) => {
        const speedKmh =
          position.coords.speed !== null && position.coords.speed >= 0
            ? Math.round(position.coords.speed * 3.6 * 10) / 10
            : 0;
        const posObj = {
          lat: position.coords.latitude,
          lng: position.coords.longitude,
          accuracy: Math.round(position.coords.accuracy || 0),
          speedKmh,
          headingDeg:
            position.coords.heading !== null && !Number.isNaN(position.coords.heading)
              ? position.coords.heading
              : null,
        };
        setLocationPerm('granted');
        setCurrentPos(posObj);
        setManualLat(posObj.lat.toFixed(6));
        setManualLng(posObj.lng.toFixed(6));
        runHazardMatch(posObj);
      },
      (err) => {
        if (err.code === err.PERMISSION_DENIED) {
          setLocationPerm('denied');
          setGpsError(
            'Location permission was denied. Enable location access in your browser site settings, or click the map to select a location for manual reporting.'
          );
        } else if (err.code === err.POSITION_UNAVAILABLE) {
          setGpsError('GPS position unavailable. Ensure location services are enabled on your device.');
        } else {
          setGpsError('Location request timed out. Try again or pick a location on the map.');
        }
      },
      { enableHighAccuracy: true, timeout: 10000, maximumAge: 5000 }
    );
  };

  const startJourney = async () => {
    setGpsError(null);
    if (user && !user.privacy_consent) {
      setFeedback({
        type: 'error',
        text: 'Privacy consent is revoked. Re-enable consent in Privacy Settings before starting a journey.',
      });
      return;
    }

    if (!sensorSupport.geolocation) {
      setLocationPerm('unsupported');
      setGpsError('Geolocation API unavailable in this browser.');
      return;
    }

    if (sensorSupport.deviceMotion && (!user || user.auto_detect_enabled)) {
      try {
        const granted = await requestMotionPermissionIfNeeded();
        setMotionStatus(granted ? 'active' : 'denied');
      } catch {
        setMotionStatus('denied');
      }
    } else {
      setMotionStatus('unsupported');
    }

    // Request screen wake lock so driver warnings stay visible
    if (sensorSupport.wakeLock) {
      try {
        wakeLockRef.current = await navigator.wakeLock.request('screen');
      } catch {
        // non-fatal
      }
    }

    detectorRef.current.reset();
    setJourneyActive(true);
    setFeedback({ type: 'success', text: 'Journey monitoring active. Processing motion & speed locally.' });

    watchIdRef.current = navigator.geolocation.watchPosition(
      (position) => {
        const rawSpeed =
          position.coords.speed !== null && position.coords.speed >= 0
            ? position.coords.speed * 3.6
            : null;
        const det = detectorRef.current.pushSample({
          speedKmh: rawSpeed,
          lat: position.coords.latitude,
          lng: position.coords.longitude,
          timestampMs: position.timestamp || Date.now(),
        });
        const posObj = {
          lat: position.coords.latitude,
          lng: position.coords.longitude,
          accuracy: Math.round(position.coords.accuracy || 0),
          speedKmh: Math.round(det.speedKmh * 10) / 10,
          headingDeg:
            position.coords.heading !== null && !Number.isNaN(position.coords.heading)
              ? position.coords.heading
              : det.headingDeg,
        };
        setLocationPerm('granted');
        setCurrentPos(posObj);
        setManualLat(posObj.lat.toFixed(6));
        setManualLng(posObj.lng.toFixed(6));
        setAnomalyState(det.evaluation);

        if (det.evaluation.isAnomaly && (!user || user.auto_detect_enabled)) {
          setPendingAnomaly(det.evaluation);
          if (voiceEnabled) {
            speakWarning('Sudden vehicle stop detected. Confirm if you are a road hazard.', {
              key: 'auto-anomaly',
              priority: 'critical',
              cooldownMs: 25000,
              enabled: voiceEnabled,
            });
          }
        }

        const now = Date.now();
        if (now - lastPingRef.current >= 3500) {
          lastPingRef.current = now;
          runHazardMatch(posObj);
        }
      },
      (err) => {
        if (err.code === err.PERMISSION_DENIED) {
          setLocationPerm('denied');
          setGpsError(
            'Location access denied. MUNNARI cannot track live hazards without permission. Use manual map selection if needed.'
          );
          stopJourney();
        } else {
          setGpsError(`GPS signal issue: ${err.message}`);
        }
      },
      { enableHighAccuracy: true, maximumAge: 3000, timeout: 12000 }
    );
  };

  const handleManualReport = async (e) => {
    e?.preventDefault();
    if (!user) {
      onRequireAuth?.('Please sign in or register as a driver to submit real hazard reports.');
      return;
    }
    const lat = parseFloat(manualLat || currentPos?.lat);
    const lng = parseFloat(manualLng || currentPos?.lng);
    if (Number.isNaN(lat) || Number.isNaN(lng)) {
      setFeedback({
        type: 'error',
        text: 'No coordinates selected. Grant location permission or click anywhere on the map to pin the hazard.',
      });
      return;
    }
    setReportBusy(true);
    setFeedback(null);
    try {
      const res = await api.reportHazard({
        lat,
        lng,
        heading_deg: currentPos?.headingDeg ?? null,
        road_name: reportRoad || 'Driver-reported road segment',
        hazard_type: reportType,
        severity: reportSeverity,
        source: 'manual_driver',
        is_simulation: false,
        description: reportDesc,
      });
      setReportDesc('');
      refreshHazards();
      setFeedback({
        type: 'success',
        text:
          res.action === 'corroborated_duplicate'
            ? `Merged with existing hazard #${res.hazard.id} (${res.duplicate_distance_m}m away). Confidence raised to ${Math.round(res.hazard.confidence * 100)}%.`
            : `Hazard #${res.hazard.id} reported and broadcast in real time.`,
      });
    } catch (err) {
      setFeedback({ type: 'error', text: err.message });
    } finally {
      setReportBusy(false);
    }
  };

  const handlePublishAutoAnomaly = async () => {
    if (!user) {
      onRequireAuth?.('Sign in to publish an automatically detected hazard event.');
      return;
    }
    const lat = currentPos?.lat ?? parseFloat(manualLat);
    const lng = currentPos?.lng ?? parseFloat(manualLng);
    if (!lat || !lng || Number.isNaN(lat) || Number.isNaN(lng)) {
      setFeedback({ type: 'error', text: 'Coordinates unavailable for automatic hazard upload.' });
      return;
    }
    setReportBusy(true);
    try {
      const res = await api.reportHazard({
        lat,
        lng,
        heading_deg: currentPos?.headingDeg ?? null,
        road_name: reportRoad || 'Auto-detected stop location',
        hazard_type: pendingAnomaly.recommendedType || 'stopped_vehicle',
        severity: pendingAnomaly.recommendedSeverity || 'high',
        source: 'auto_motion',
        is_simulation: false,
        anomaly_score: pendingAnomaly.score,
        description: `Auto-detected: ${pendingAnomaly.reasons.join(', ')}`,
      });
      setPendingAnomaly(null);
      refreshHazards();
      setFeedback({
        type: 'success',
        text: `Auto-detected hazard #${res.hazard.id} published (confidence ${Math.round(res.hazard.confidence * 100)}%).`,
      });
    } catch (err) {
      setFeedback({ type: 'error', text: err.message });
    } finally {
      setReportBusy(false);
    }
  };

  const handleConfirm = async (hazardId) => {
    if (!user) {
      onRequireAuth?.('Sign in to confirm active hazards.');
      return;
    }
    try {
      const res = await api.confirmHazard(hazardId, 'Confirmed present by approaching driver');
      setFeedback({
        type: 'success',
        text: `Confirmed hazard #${hazardId}. Confidence updated to ${Math.round(res.hazard.confidence * 100)}%.`,
      });
      if (currentPos) runHazardMatch(currentPos);
    } catch (err) {
      setFeedback({ type: 'error', text: err.message });
    }
  };

  const handleClear = async (hazardId) => {
    if (!user) {
      onRequireAuth?.('Sign in to report road clearance.');
      return;
    }
    try {
      const res = await api.clearHazard(hazardId, 'Reported clear by driver');
      setFeedback({
        type: 'success',
        text:
          res.action === 'cleared'
            ? `Hazard #${hazardId} cleared from active road warnings.`
            : `Clearance vote recorded for hazard #${hazardId}. Confidence adjusted to ${Math.round(res.hazard.confidence * 100)}%.`,
      });
      if (currentPos) runHazardMatch(currentPos);
    } catch (err) {
      setFeedback({ type: 'error', text: err.message });
    }
  };

  const handlePrivacyToggle = async (field, value) => {
    if (!user) return;
    setPrivacyBusy(true);
    try {
      await updatePrivacy({ [field]: value });
      setFeedback({ type: 'success', text: 'Privacy preferences updated.' });
    } catch (err) {
      setFeedback({ type: 'error', text: err.message });
    } finally {
      setPrivacyBusy(false);
    }
  };

  const handleDeleteAccount = async () => {
    setPrivacyBusy(true);
    try {
      await deleteAccount();
      setDeleteConfirm(false);
      setFeedback({ type: 'info', text: 'Your account and personal identifiers were permanently deleted.' });
    } catch (err) {
      setFeedback({ type: 'error', text: err.message });
    } finally {
      setPrivacyBusy(false);
    }
  };

  const currentSpeed = currentPos?.speedKmh ?? 0;
  const localKin = computeWarningDistanceLocal({
    speedKmh: currentSpeed,
    reactionTimeS: user?.reaction_time_s ?? publicConfig.reaction_time_s,
    brakingDecelMs2: user?.braking_decel_ms2 ?? publicConfig.braking_decel_ms2,
    safetyMarginM: publicConfig.safety_margin_m,
  });

  const visibleHazards = includeSimAlerts ? hazards : hazards.filter((h) => !h.is_simulation);
  const topAlert = matches[0] || null;
  const mapCenter = currentPos ? [currentPos.lat, currentPos.lng] : [12.9675, 79.9419];

  return (
    <div className="mx-auto max-w-7xl space-y-5 px-4 py-5">
      {/* Sub-navigation */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-black tracking-tight text-white">Driver Safety Console</h1>
          <p className="text-xs text-slate-400">
            Local sensor processing · Real-time WebSocket warnings · Zero journey-track storage
          </p>
        </div>

        <div className="flex items-center gap-1 rounded-xl border border-navy-700 bg-navy-900 p-1">
          {[
            { id: 'drive', label: 'Drive & Report', icon: Compass },
            { id: 'history', label: 'Hazard History', icon: History },
            { id: 'privacy', label: 'Privacy Settings', icon: Shield },
          ].map((t) => {
            const Icon = t.icon;
            return (
              <button
                key={t.id}
                type="button"
                onClick={() => setSubTab(t.id)}
                className={`flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-bold transition ${
                  subTab === t.id ? 'bg-navy-700 text-amber-300' : 'text-slate-300 hover:text-white'
                }`}
              >
                <Icon className="h-3.5 w-3.5" />
                {t.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* Feedback banner */}
      {feedback && (
        <div
          className={`flex items-center justify-between gap-3 rounded-xl border px-4 py-2.5 text-sm ${
            feedback.type === 'error'
              ? 'border-red-500/50 bg-red-500/15 text-red-200'
              : feedback.type === 'success'
              ? 'border-emerald-500/50 bg-emerald-500/15 text-emerald-200'
              : 'border-cyan-500/40 bg-cyan-500/10 text-cyan-200'
          }`}
        >
          <span>{feedback.text}</span>
          <button
            type="button"
            onClick={() => setFeedback(null)}
            className="text-xs font-bold opacity-80 hover:opacity-100"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Pending automatic stopped-vehicle anomaly prompt */}
      {pendingAnomaly && (
        <div className="rounded-2xl border-2 border-orange-400 bg-orange-950/90 p-4 shadow-xl">
          <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
            <div>
              <div className="text-xs font-black uppercase tracking-widest text-orange-300">
                On-Device Anomaly Detected (Score {Math.round(pendingAnomaly.score * 100)}%)
              </div>
              <p className="mt-1 text-sm text-orange-50">
                Possible unplanned vehicle stop ({pendingAnomaly.reasons.join(', ')}). Publish a hazard warning to protect approaching drivers?
              </p>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={handlePublishAutoAnomaly}
                disabled={reportBusy}
                className="btn-danger text-xs"
              >
                Publish Hazard Alert
              </button>
              <button
                type="button"
                onClick={() => setPendingAnomaly(null)}
                className="btn-ghost text-xs"
              >
                I Am Safe (Cancel)
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Prominent approaching hazard warning banner */}
      {topAlert && (
        <WarningBanner
          match={topAlert}
          voiceEnabled={voiceEnabled}
          onToggleVoice={() => setVoiceEnabled((v) => !v)}
          onSpeakNow={() =>
            speakWarning(topAlert.voice_message, {
              key: `manual-${Date.now()}`,
              priority: 'critical',
              cooldownMs: 0,
              enabled: true,
            })
          }
          onConfirm={handleConfirm}
          onClear={handleClear}
        />
      )}

      {/* ============== DRIVE & REPORT TAB ============== */}
      {subTab === 'drive' && (
        <div className="grid gap-5 lg:grid-cols-3">
          {/* Left 2 cols: Journey Control + Map + Nearby list */}
          <div className="space-y-5 lg:col-span-2">
            {/* Journey control & telemetry bar */}
            <div className="panel p-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-2">
                  {!journeyActive ? (
                    <button type="button" onClick={startJourney} className="btn-primary py-3 px-5 text-sm">
                      <Play className="h-4 w-4 fill-current" />
                      Start Journey
                    </button>
                  ) : (
                    <button type="button" onClick={stopJourney} className="btn-danger py-3 px-5 text-sm">
                      <Square className="h-4 w-4 fill-current" />
                      End Journey
                    </button>
                  )}
                  <button type="button" onClick={requestLocationOnce} className="btn-ghost text-xs">
                    <MapPin className="h-4 w-4" />
                    Locate Me
                  </button>
                  <button
                    type="button"
                    onClick={() => setVoiceEnabled((v) => !v)}
                    className="btn-ghost text-xs"
                  >
                    {voiceEnabled ? (
                      <Volume2 className="h-4 w-4 text-emerald-400" />
                    ) : (
                      <VolumeX className="h-4 w-4 text-slate-400" />
                    )}
                    {voiceEnabled ? 'Voice On' : 'Voice Off'}
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      speakWarning('MUNNARI voice warning system is active and ready.', {
                        key: 'voice-test',
                        priority: 'normal',
                        cooldownMs: 0,
                        enabled: true,
                      })
                    }
                    className="btn-ghost text-xs"
                  >
                    Test Voice
                  </button>
                </div>

                <label className="flex cursor-pointer items-center gap-2 text-xs font-semibold text-violet-200">
                  <input
                    type="checkbox"
                    checked={includeSimAlerts}
                    onChange={(e) => setIncludeSimAlerts(e.target.checked)}
                    className="h-4 w-4 accent-violet-500"
                  />
                  Show simulation alerts on map
                </label>
              </div>

              {gpsError && (
                <div className="mt-3 flex items-start gap-2 rounded-xl border border-amber-500/50 bg-amber-500/15 p-3 text-xs text-amber-100">
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
                  <span>{gpsError}</span>
                </div>
              )}

              {/* Live telemetry strip */}
              <div className="mt-4 grid grid-cols-2 gap-2.5 sm:grid-cols-4">
                <div className="panel-muted p-3">
                  <div className="text-[10px] font-bold uppercase tracking-wider text-slate-400">Location Perm</div>
                  <div
                    className={`mt-1 text-sm font-bold uppercase ${
                      locationPerm === 'granted'
                        ? 'text-emerald-300'
                        : locationPerm === 'denied'
                        ? 'text-red-300'
                        : 'text-amber-300'
                    }`}
                  >
                    {locationPerm}
                  </div>
                  <div className="mt-0.5 font-mono text-[10px] text-slate-400">
                    {currentPos ? `${currentPos.lat.toFixed(4)}, ${currentPos.lng.toFixed(4)}` : 'No GPS fix yet'}
                  </div>
                </div>
                <div className="panel-muted p-3">
                  <div className="text-[10px] font-bold uppercase tracking-wider text-slate-400">Speed / Heading</div>
                  <div className="mt-1 font-mono text-sm font-bold text-cyan-300">
                    {currentSpeed.toFixed(1)} km/h
                  </div>
                  <div className="mt-0.5 text-[10px] text-slate-400">
                    {formatHeading(currentPos?.headingDeg)}
                  </div>
                </div>
                <div className="panel-muted p-3">
                  <div className="text-[10px] font-bold uppercase tracking-wider text-slate-400">Warning Horizon</div>
                  <div className="mt-1 font-mono text-sm font-bold text-amber-300">
                    {formatDistance(localKin.warningM)}
                  </div>
                  <div className="mt-0.5 text-[10px] text-slate-400">
                    Stop: {localKin.stoppingM}m · tᵣ={user?.reaction_time_s ?? publicConfig.reaction_time_s}s
                  </div>
                </div>
                <div className="panel-muted p-3">
                  <div className="text-[10px] font-bold uppercase tracking-wider text-slate-400">Auto-Detector</div>
                  <div className="mt-1 flex items-center gap-1.5 text-sm font-bold text-slate-100">
                    <Smartphone className="h-3.5 w-3.5 text-emerald-400" />
                    {journeyActive ? `${Math.round((anomalyState.score || 0) * 100)}% risk` : 'Standby'}
                  </div>
                  <div className="mt-0.5 text-[10px] text-slate-400">
                    Motion: {motionStatus} · Jolt: {peakAccel.toFixed(1)} m/s²
                  </div>
                </div>
              </div>
              {lastPingMs > 0 && (
                <div className="mt-2 text-[10px] text-slate-500">
                  Last ephemeral hazard check: {new Date(lastPingMs).toLocaleTimeString()} (location NOT stored)
                </div>
              )}
            </div>

            {/* Interactive Map */}
            <div className="panel p-3">
              <div className="mb-2 flex items-center justify-between px-1">
                <span className="text-xs font-bold uppercase tracking-wider text-slate-300">
                  Live Hazard Map — Click map to pin manual report
                </span>
                <span className="text-[11px] text-slate-400">
                  {visibleHazards.length} active hazard{visibleHazards.length === 1 ? '' : 's'}
                </span>
              </div>
              <HazardMap
                hazards={visibleHazards}
                center={mapCenter}
                driverPosition={
                  currentPos
                    ? {
                        lat: currentPos.lat,
                        lng: currentPos.lng,
                        headingDeg: currentPos.headingDeg,
                        label: 'YOU',
                      }
                    : null
                }
                warningRadiusM={currentPos ? localKin.warningM : null}
                onMapClick={({ lat, lng }) => {
                  setManualLat(lat.toFixed(6));
                  setManualLng(lng.toFixed(6));
                }}
              />
            </div>

            {/* Nearby Hazards List */}
            <div className="panel p-4">
              <div className="mb-3 flex items-center justify-between">
                <h2 className="text-sm font-bold uppercase tracking-wider text-white">
                  Active Hazards Feed ({visibleHazards.length})
                </h2>
                <button type="button" onClick={refreshHazards} className="btn-ghost px-2.5 py-1 text-xs">
                  Refresh
                </button>
              </div>

              {visibleHazards.length === 0 ? (
                <div className="rounded-xl border border-dashed border-navy-600 p-6 text-center text-sm text-slate-400">
                  No active hazards reported right now. MUNNARI never injects fake real-world hazards — submit a report on the right or try <strong className="text-violet-300">Simulation Mode</strong> for a live 2-driver demo.
                </div>
              ) : (
                <div className="space-y-2.5">
                  {visibleHazards.map((h) => (
                    <div
                      key={h.id}
                      className="panel-muted flex flex-col gap-3 p-3 sm:flex-row sm:items-center sm:justify-between"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-bold text-white">
                            #{h.id} {HAZARD_TYPE_LABELS[h.hazard_type] || h.hazard_type}
                          </span>
                          <DataSourceBadge isSimulation={h.is_simulation} />
                          <SeverityBadge severity={h.severity} />
                        </div>
                        <p className="mt-1 truncate text-xs text-slate-400">
                          {h.road_name || 'Reported road segment'} · {h.lat.toFixed(4)}, {h.lng.toFixed(4)} ·{' '}
                          {h.corroborations} corroboration{h.corroborations === 1 ? '' : 's'}
                        </p>
                        <div className="mt-1.5 max-w-xs">
                          <ConfidenceMeter confidence={h.confidence} compact />
                        </div>
                      </div>
                      <div className="flex shrink-0 items-center gap-2">
                        <button
                          type="button"
                          onClick={() => handleConfirm(h.id)}
                          className="btn-ghost px-2.5 py-1.5 text-xs"
                        >
                          Confirm
                        </button>
                        <button
                          type="button"
                          onClick={() => handleClear(h.id)}
                          className="btn-success px-2.5 py-1.5 text-xs"
                        >
                          Clear
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>

          {/* Right col: Quick Manual Hazard Report */}
          <div className="space-y-5">
            <div className="panel p-5">
              <div className="mb-3 flex items-center gap-2">
                <AlertTriangle className="h-5 w-5 text-amber-400" />
                <h2 className="text-base font-bold text-white">Report Road Hazard</h2>
              </div>
              <p className="mb-4 text-xs text-slate-400">
                Submits a real-world hazard report tagged with your pseudonymous ID (never exposes your name on the map).
              </p>

              <form onSubmit={handleManualReport} className="space-y-3.5">
                <div>
                  <label className="label-dark">Hazard Type</label>
                  <select
                    value={reportType}
                    onChange={(e) => setReportType(e.target.value)}
                    className="input-dark"
                  >
                    <option value="stopped_vehicle">Stopped Vehicle</option>
                    <option value="breakdown">Vehicle Breakdown</option>
                    <option value="accident">Accident / Collision</option>
                    <option value="obstacle">Road Obstacle</option>
                    <option value="slow_traffic">Sudden Congestion</option>
                  </select>
                </div>

                <div>
                  <label className="label-dark">Severity</label>
                  <div className="grid grid-cols-2 gap-2">
                    {['low', 'medium', 'high', 'critical'].map((sev) => (
                      <button
                        key={sev}
                        type="button"
                        onClick={() => setReportSeverity(sev)}
                        className={`rounded-xl border py-2 text-xs font-bold uppercase transition ${
                          reportSeverity === sev
                            ? sev === 'critical'
                              ? 'border-red-400 bg-red-500/25 text-red-100'
                              : 'border-amber-400 bg-amber-500/25 text-amber-100'
                            : 'border-navy-700 bg-navy-950 text-slate-400 hover:text-white'
                        }`}
                      >
                        {sev}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="label-dark">Latitude</label>
                    <input
                      type="text"
                      value={manualLat}
                      onChange={(e) => setManualLat(e.target.value)}
                      placeholder="Click map / GPS"
                      className="input-dark font-mono text-xs"
                    />
                  </div>
                  <div>
                    <label className="label-dark">Longitude</label>
                    <input
                      type="text"
                      value={manualLng}
                      onChange={(e) => setManualLng(e.target.value)}
                      placeholder="Click map / GPS"
                      className="input-dark font-mono text-xs"
                    />
                  </div>
                </div>

                <div>
                  <label className="label-dark">Road / Landmark</label>
                  <input
                    type="text"
                    value={reportRoad}
                    onChange={(e) => setReportRoad(e.target.value)}
                    placeholder="e.g., NH-48 near Toll Plaza"
                    className="input-dark"
                  />
                </div>

                <div>
                  <label className="label-dark">Notes (Optional)</label>
                  <textarea
                    rows={2}
                    value={reportDesc}
                    onChange={(e) => setReportDesc(e.target.value)}
                    placeholder="e.g., Unlit truck stopped in left lane"
                    className="input-dark resize-none"
                  />
                </div>

                <button type="submit" disabled={reportBusy} className="btn-danger w-full py-3">
                  <AlertTriangle className="h-4 w-4" />
                  {reportBusy ? 'Reporting…' : 'Broadcast Real Hazard Alert'}
                </button>
              </form>
            </div>

            {/* Device Motion Diagnostic */}
            <div className="panel p-4 text-xs">
              <div className="mb-2 flex items-center justify-between">
                <span className="font-bold uppercase tracking-wider text-slate-200">
                  Edge Sensor Capabilities
                </span>
                <span className="font-mono text-[10px] text-emerald-300">LOCAL ONLY</span>
              </div>
              <div className="space-y-1.5 text-slate-300">
                <div className="flex justify-between">
                  <span>Geolocation API</span>
                  <span className={sensorSupport.geolocation ? 'text-emerald-300 font-semibold' : 'text-red-300'}>
                    {sensorSupport.geolocation ? 'Supported' : 'Unsupported'}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span>DeviceMotion API</span>
                  <span className={sensorSupport.deviceMotion ? 'text-emerald-300 font-semibold' : 'text-amber-300'}>
                    {sensorSupport.deviceMotion ? 'Supported' : 'Desktop / Unavailable'}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span>Web Speech Warnings</span>
                  <span className={sensorSupport.speechSynthesis ? 'text-emerald-300 font-semibold' : 'text-red-300'}>
                    {sensorSupport.speechSynthesis ? 'Supported' : 'Unsupported'}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span>Screen Wake Lock</span>
                  <span className={sensorSupport.wakeLock ? 'text-emerald-300 font-semibold' : 'text-slate-400'}>
                    {sensorSupport.wakeLock ? 'Supported' : 'Optional'}
                  </span>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ============== HAZARD HISTORY TAB ============== */}
      {subTab === 'history' && (
        <div className="panel p-5">
          <div className="mb-4 flex items-center justify-between">
            <div>
              <h2 className="text-lg font-bold text-white">My Hazard Event History</h2>
              <p className="text-xs text-slate-400">
                Only hazard reports/confirmations you submitted. Complete GPS journey histories are never stored.
              </p>
            </div>
            {user && (
              <button type="button" onClick={loadHistory} className="btn-ghost text-xs">
                Refresh
              </button>
            )}
          </div>

          {!user ? (
            <div className="rounded-xl border border-dashed border-navy-600 p-8 text-center">
              <Lock className="mx-auto mb-2 h-8 w-8 text-slate-500" />
              <p className="text-sm text-slate-300">Sign in to view your submitted hazard reports.</p>
              <button
                type="button"
                onClick={() => onRequireAuth?.('Sign in to access your hazard report history.')}
                className="btn-primary mt-4 text-xs"
              >
                Sign In / Register
              </button>
            </div>
          ) : historyLoading ? (
            <p className="text-sm text-slate-400">Loading history…</p>
          ) : history.length === 0 ? (
            <p className="rounded-xl border border-dashed border-navy-600 p-6 text-center text-sm text-slate-400">
              You have not reported or acted on any hazards yet.
            </p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-navy-700 text-[10px] uppercase tracking-wider text-slate-400">
                  <tr>
                    <th className="pb-2 pr-4">Hazard</th>
                    <th className="pb-2 pr-4">Action</th>
                    <th className="pb-2 pr-4">Type</th>
                    <th className="pb-2 pr-4">Status</th>
                    <th className="pb-2 pr-4">Confidence</th>
                    <th className="pb-2">Time</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-navy-800">
                  {history.map((item) => (
                    <tr key={item.report_id} className="text-slate-200">
                      <td className="py-3 pr-4">
                        <div className="font-bold">#{item.hazard_id} {HAZARD_TYPE_LABELS[item.hazard_type] || item.hazard_type}</div>
                        <div className="text-[11px] text-slate-400">{item.road_name || 'Road segment'}</div>
                      </td>
                      <td className="py-3 pr-4 uppercase font-semibold text-amber-300">{item.action}</td>
                      <td className="py-3 pr-4"><DataSourceBadge isSimulation={item.is_simulation} /></td>
                      <td className="py-3 pr-4"><HazardStatusBadge status={item.status} /></td>
                      <td className="py-3 pr-4"><ConfidenceMeter confidence={item.confidence_after} compact /></td>
                      <td className="py-3 font-mono text-[11px] text-slate-400">
                        {new Date(item.created_at).toLocaleString()}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* ============== PRIVACY SETTINGS TAB ============== */}
      {subTab === 'privacy' && (
        <div className="panel p-5">
          <h2 className="text-lg font-bold text-white">Privacy & Location Controls</h2>
          <p className="mt-1 text-xs text-slate-400">
            MUNNARI processes movement data locally on your smartphone and uploads only necessary hazard events.
          </p>

          {!user ? (
            <div className="mt-5 rounded-xl border border-dashed border-navy-600 p-8 text-center">
              <Shield className="mx-auto mb-2 h-8 w-8 text-slate-500" />
              <p className="text-sm text-slate-300">Sign in to manage persistent consent and privacy controls.</p>
              <button
                type="button"
                onClick={() => onRequireAuth?.('Sign in to manage your driver privacy settings.')}
                className="btn-primary mt-4 text-xs"
              >
                Sign In / Register
              </button>
            </div>
          ) : (
            <div className="mt-5 space-y-4">
              {[
                {
                  key: 'privacy_consent',
                  title: 'Overall Data Processing Consent',
                  desc: 'Required for submitting real-world hazard reports. Revoking automatically pauses location checks and auto-detection.',
                },
                {
                  key: 'location_sharing_enabled',
                  title: 'Ephemeral Location Hazard Matching',
                  desc: 'Allows checking your current vector against active hazards. Coordinates are never saved to any journey table.',
                },
                {
                  key: 'auto_detect_enabled',
                  title: 'On-Device Stopped-Vehicle Detection',
                  desc: 'Processes GPS speed & DeviceMotion locally in RAM to detect unplanned stops and hard braking.',
                },
                {
                  key: 'voice_warnings_enabled',
                  title: 'Web Speech Voice Warnings',
                  desc: 'Automatically speaks concise warnings when approaching urgent hazards ahead.',
                },
                {
                  key: 'anonymous_reporting',
                  title: 'Pseudonymous Hazard Reporting',
                  desc: 'Uses a non-reversible vehicle tag (VEH-XXXXXX) on hazard audit logs. Identity is never shown on public maps.',
                },
              ].map((ctrl) => (
                <div
                  key={ctrl.key}
                  className="panel-muted flex items-center justify-between gap-4 p-4"
                >
                  <div>
                    <div className="text-sm font-bold text-white">{ctrl.title}</div>
                    <div className="mt-0.5 text-xs text-slate-400">{ctrl.desc}</div>
                  </div>
                  <button
                    type="button"
                    disabled={privacyBusy}
                    onClick={() => handlePrivacyToggle(ctrl.key, !user[ctrl.key])}
                    className={`relative h-7 w-12 shrink-0 rounded-full transition ${
                      user[ctrl.key] ? 'bg-emerald-500' : 'bg-navy-700'
                    }`}
                    aria-pressed={Boolean(user[ctrl.key])}
                  >
                    <span
                      className={`absolute top-1 h-5 w-5 rounded-full bg-white shadow transition-all ${
                        user[ctrl.key] ? 'left-6' : 'left-1'
                      }`}
                    />
                  </button>
                </div>
              ))}

              {/* Kinematics assumptions */}
              <div className="panel-muted grid gap-4 p-4 sm:grid-cols-2">
                <div>
                  <label className="label-dark">Driver Reaction Time (seconds): {user.reaction_time_s}s</label>
                  <input
                    type="range"
                    min="0.8"
                    max="4.0"
                    step="0.2"
                    value={user.reaction_time_s}
                    onChange={(e) => handlePrivacyToggle('reaction_time_s', parseFloat(e.target.value))}
                    className="w-full accent-amber-500"
                  />
                  <p className="mt-1 text-[11px] text-slate-400">
                    Higher values warn earlier (recommended 2.0–2.5s for Indian highways).
                  </p>
                </div>
                <div>
                  <label className="label-dark">Braking Deceleration (m/s²): {user.braking_decel_ms2}</label>
                  <input
                    type="range"
                    min="2.5"
                    max="8.0"
                    step="0.5"
                    value={user.braking_decel_ms2}
                    onChange={(e) => handlePrivacyToggle('braking_decel_ms2', parseFloat(e.target.value))}
                    className="w-full accent-amber-500"
                  />
                  <p className="mt-1 text-[11px] text-slate-400">
                    Lower values assume wet/uneven surfaces and increase warning distance.
                  </p>
                </div>
              </div>

              {/* Right to erasure */}
              {user.role !== 'admin' && (
                <div className="rounded-xl border border-red-500/40 bg-red-950/30 p-4">
                  <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                    <div>
                      <div className="text-sm font-bold text-red-200">Delete Account & Personal Data</div>
                      <div className="text-xs text-slate-400">
                        Removes your profile and detaches your identity from historical hazard events.
                      </div>
                    </div>
                    {!deleteConfirm ? (
                      <button
                        type="button"
                        onClick={() => setDeleteConfirm(true)}
                        className="btn-ghost border-red-500/50 text-xs text-red-200 hover:bg-red-900/40"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                        Erase My Data
                      </button>
                    ) : (
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          disabled={privacyBusy}
                          onClick={handleDeleteAccount}
                          className="btn-danger text-xs"
                        >
                          Confirm Permanent Delete
                        </button>
                        <button
                          type="button"
                          onClick={() => setDeleteConfirm(false)}
                          className="btn-ghost text-xs"
                        >
                          Cancel
                        </button>
                      </div>
                    )}
                  </div>
                </div>
              )}

              <div className="flex items-center gap-2 text-xs text-emerald-300">
                <CheckCircle2 className="h-4 w-4" />
                <span>Zero journey-history guarantee enforced at the API & SQLite schema layer.</span>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
