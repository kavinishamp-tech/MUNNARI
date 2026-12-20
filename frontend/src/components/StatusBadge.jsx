import { FlaskConical, Radio } from 'lucide-react';

export function DataSourceBadge({ isSimulation }) {
  if (isSimulation) {
    return (
      <span className="inline-flex items-center gap-1 rounded-full border border-violet-400/50 bg-violet-500/20 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-violet-200">
        <FlaskConical className="h-3 w-3" />
        Simulation
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 rounded-full border border-emerald-400/40 bg-emerald-500/15 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-emerald-300">
      <Radio className="h-3 w-3" />
      Real Report
    </span>
  );
}

export function SeverityBadge({ severity }) {
  const styles = {
    critical: 'border-red-400/60 bg-red-500/25 text-red-200',
    high: 'border-orange-400/50 bg-orange-500/20 text-orange-200',
    medium: 'border-amber-400/50 bg-amber-500/20 text-amber-200',
    low: 'border-sky-400/40 bg-sky-500/15 text-sky-200',
  };
  return (
    <span
      className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider ${
        styles[severity] || styles.medium
      }`}
    >
      {severity}
    </span>
  );
}

export function HazardStatusBadge({ status }) {
  const styles = {
    active: 'border-amber-400/50 bg-amber-500/20 text-amber-200',
    cleared: 'border-emerald-400/40 bg-emerald-500/15 text-emerald-200',
    resolved: 'border-cyan-400/40 bg-cyan-500/15 text-cyan-200',
    expired: 'border-slate-500/50 bg-slate-600/25 text-slate-300',
  };
  return (
    <span
      className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider ${
        styles[status] || styles.active
      }`}
    >
      {status}
    </span>
  );
}
