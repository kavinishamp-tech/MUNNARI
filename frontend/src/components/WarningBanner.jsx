import { AlertOctagon, AlertTriangle, CheckCircle2, Volume2, VolumeX } from 'lucide-react';
import { formatDistance, HAZARD_TYPE_LABELS } from '../lib/geo';
import { DataSourceBadge } from './StatusBadge';

export function WarningBanner({ match, voiceEnabled, onToggleVoice, onSpeakNow, onConfirm, onClear }) {
  if (!match) return null;

  const isCritical = match.alert_level === 'CRITICAL';
  const isWarning = match.alert_level === 'WARNING';

  const containerClass = isCritical
    ? 'border-red-400 bg-red-950/95 text-red-50 urgent-banner-pulse'
    : isWarning
    ? 'border-amber-400 bg-amber-950/95 text-amber-50'
    : 'border-cyan-400/60 bg-navy-850/95 text-cyan-50';

  const Icon = isCritical ? AlertOctagon : AlertTriangle;

  return (
    <div className={`rounded-2xl border-2 p-4 shadow-2xl transition-all ${containerClass}`} role="alert" aria-live="assertive">
      <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
        <div className="flex items-start gap-3">
          <div className={`mt-0.5 rounded-xl p-2.5 ${isCritical ? 'bg-red-500 text-white' : isWarning ? 'bg-amber-400 text-navy-950' : 'bg-cyan-500/20 text-cyan-300'}`}>
            <Icon className="h-7 w-7" />
          </div>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs font-black uppercase tracking-widest">
                {match.alert_level} WARNING
              </span>
              <DataSourceBadge isSimulation={match.is_simulation} />
              <span className="rounded-md bg-black/30 px-2 py-0.5 font-mono text-[11px] font-semibold">
                {match.direction_match.replace(/_/g, ' ')}
              </span>
            </div>
            <h3 className="mt-1 text-xl font-black tracking-tight md:text-2xl">
              {HAZARD_TYPE_LABELS[match.hazard_type] || match.hazard_type} Ahead — {formatDistance(match.distance_m)}
            </h3>
            <p className="mt-0.5 text-sm opacity-90">
              {match.road_name || 'Ahead on your route'} · Warning zone: {formatDistance(match.warning_distance_m)} · Stopping est.: {formatDistance(match.stopping_distance_m)}
              {match.ttc_s ? ` · TTC: ${match.ttc_s}s` : ''} · Confidence: {Math.round(match.confidence * 100)}%
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {onSpeakNow && (
            <button type="button" onClick={onSpeakNow} className="btn-ghost text-xs">
              <Volume2 className="h-4 w-4" />
              Speak Alert
            </button>
          )}
          {onToggleVoice && (
            <button type="button" onClick={onToggleVoice} className="btn-ghost text-xs" title="Toggle voice alerts">
              {voiceEnabled ? <Volume2 className="h-4 w-4 text-emerald-400" /> : <VolumeX className="h-4 w-4 text-slate-400" />}
              {voiceEnabled ? 'Voice On' : 'Muted'}
            </button>
          )}
          {onConfirm && (
            <button type="button" onClick={() => onConfirm(match.hazard_id)} className="btn-primary text-xs">
              Still There
            </button>
          )}
          {onClear && (
            <button type="button" onClick={() => onClear(match.hazard_id)} className="btn-success text-xs">
              <CheckCircle2 className="h-4 w-4" />
              Road Clear
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
