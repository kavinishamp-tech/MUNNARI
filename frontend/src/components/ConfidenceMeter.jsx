export function ConfidenceMeter({ confidence, showLabel = true, compact = false }) {
  const pct = Math.round(Math.max(0, Math.min(1, Number(confidence || 0))) * 100);
  const color =
    pct >= 75 ? 'bg-emerald-400' : pct >= 50 ? 'bg-amber-400' : 'bg-red-400';
  const textColor =
    pct >= 75 ? 'text-emerald-300' : pct >= 50 ? 'text-amber-300' : 'text-red-300';
  const label = pct >= 75 ? 'HIGH' : pct >= 50 ? 'MED' : 'LOW';

  return (
    <div className={compact ? 'inline-flex items-center gap-2' : 'w-full'}>
      <div className="flex items-center justify-between gap-2 text-xs">
        {showLabel && (
          <span className={`font-mono font-semibold ${textColor}`}>
            {pct}% {!compact && <span className="text-[10px] opacity-80">({label})</span>}
          </span>
        )}
      </div>
      <div className={`${compact ? 'w-16' : 'w-full mt-1'} h-1.5 overflow-hidden rounded-full bg-navy-700`}>
        <div
          className={`h-full rounded-full transition-all duration-500 ${color}`}
          style={{ width: `${pct}%` }}
        />
      </div>
    </div>
  );
}
