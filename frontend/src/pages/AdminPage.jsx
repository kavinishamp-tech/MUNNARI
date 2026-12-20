import { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  BarChart3,
  CheckCircle2,
  Database,
  Lock,
  Map as MapIcon,
  RefreshCw,
  Server,
  Settings,
  ShieldAlert,
  Timer,
} from 'lucide-react';
import { ConfidenceMeter } from '../components/ConfidenceMeter';
import { HazardMap } from '../components/HazardMap';
import { DataSourceBadge, HazardStatusBadge, SeverityBadge } from '../components/StatusBadge';
import { useAuth } from '../context/AuthContext';
import { useLive } from '../context/LiveContext';
import { api } from '../lib/api';
import { formatHeading, HAZARD_TYPE_LABELS } from '../lib/geo';

function BarList({ items, labelKey, valueKey, colorClass = 'bg-amber-400', emptyText = 'No data yet.' }) {
  if (!items || items.length === 0) {
    return <p className="text-xs text-slate-500">{emptyText}</p>;
  }
  const maxVal = Math.max(1, ...items.map((i) => i[valueKey] || 0));
  return (
    <div className="space-y-2.5">
      {items.map((item) => {
        const val = item[valueKey] || 0;
        const pct = Math.round((val / maxVal) * 100);
        return (
          <div key={String(item[labelKey])}>
            <div className="mb-1 flex justify-between text-xs">
              <span className="font-semibold text-slate-200 capitalize">
                {String(item[labelKey]).replace(/_/g, ' ')}
              </span>
              <span className="font-mono font-bold text-slate-300">{val}</span>
            </div>
            <div className="h-2 overflow-hidden rounded-full bg-navy-800">
              <div className={`h-full rounded-full transition-all duration-500 ${colorClass}`} style={{ width: `${pct}%` }} />
            </div>
          </div>
        );
      })}
    </div>
  );
}

export function AdminPage({ onRequireAuth }) {
  const { user } = useAuth();
  const { dataRevision } = useLive();

  const [mode, setMode] = useState('all'); // all | real | simulation
  const [section, setSection] = useState('map'); // map | analytics | reports | system
  const [overview, setOverview] = useState(null);
  const [analytics, setAnalytics] = useState(null);
  const [systemHealth, setSystemHealth] = useState(null);
  const [allHazards, setAllHazards] = useState([]);
  const [selectedHazardDetail, setSelectedHazardDetail] = useState(null);
  const [statusFilter, setStatusFilter] = useState('active');
  const [minConf, setMinConf] = useState(0);
  const [configDraft, setConfigDraft] = useState(null);
  const [loading, setLoading] = useState(false);
  const [msg, setMsg] = useState(null);

  const isAdmin = user?.role === 'admin';

  const loadAll = useCallback(async () => {
    if (!isAdmin) return;
    setLoading(true);
    try {
      const [ov, an, sy, hz] = await Promise.all([
        api.adminOverview(mode),
        api.adminAnalytics(mode),
        api.adminSystem(),
        api.listHazards({ status: statusFilter, mode, min_confidence: minConf }),
      ]);
      setOverview(ov);
      setAnalytics(an);
      setSystemHealth(sy);
      setAllHazards(hz.hazards || []);
      setConfigDraft(sy.intelligence_config || null);
    } catch (err) {
      setMsg({ type: 'error', text: err.message });
    } finally {
      setLoading(false);
    }
  }, [isAdmin, mode, statusFilter, minConf]);

  useEffect(() => {
    loadAll();
  }, [loadAll, dataRevision]);

  const inspectHazard = async (hazardId) => {
    try {
      const detail = await api.hazardDetail(hazardId);
      setSelectedHazardDetail(detail);
    } catch (err) {
      setMsg({ type: 'error', text: err.message });
    }
  };

  const handleResolve = async (hazardId) => {
    try {
      await api.resolveHazard(hazardId, 'Resolved via Admin Dashboard');
      setMsg({ type: 'success', text: `Hazard #${hazardId} marked resolved.` });
      setSelectedHazardDetail(null);
      loadAll();
    } catch (err) {
      setMsg({ type: 'error', text: err.message });
    }
  };

  const handleSaveConfig = async (e) => {
    e.preventDefault();
    try {
      const res = await api.adminUpdateConfig(configDraft);
      setConfigDraft(res.config);
      setMsg({ type: 'success', text: 'Hazard intelligence parameters updated live.' });
      loadAll();
    } catch (err) {
      setMsg({ type: 'error', text: err.message });
    }
  };

  const handleSweepExpired = async () => {
    try {
      const res = await api.adminSweepExpired();
      setMsg({
        type: 'info',
        text: `Expiry sweep complete: ${res.expired_count} hazard(s) transitioned to expired.`,
      });
      loadAll();
    } catch (err) {
      setMsg({ type: 'error', text: err.message });
    }
  };

  if (!isAdmin) {
    return (
      <div className="mx-auto max-w-xl px-4 py-14">
        <div className="panel p-8 text-center">
          <Lock className="mx-auto mb-3 h-10 w-10 text-amber-400" />
          <h2 className="text-xl font-black text-white">Operations Admin Authentication Required</h2>
          <p className="mt-2 text-sm text-slate-400">
            The Admin Dashboard includes hazard moderation, intelligence tuning, analytics, and system diagnostics. Sign in with the operations admin account to continue.
          </p>
          <p className="mt-3 rounded-lg bg-navy-950 p-2.5 font-mono text-xs text-amber-300">
            admin@munnari.in / MunnariAdmin@2027
          </p>
          <button
            type="button"
            onClick={() => onRequireAuth?.('Sign in with admin@munnari.in to open the Admin Dashboard.')}
            className="btn-primary mt-5"
          >
            Sign In as Admin
          </button>
        </div>
      </div>
    );
  }

  const counts = overview?.counts || {};

  return (
    <div className="mx-auto max-w-7xl space-y-5 px-4 py-5">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-black tracking-tight text-white">Admin Operations Center</h1>
          <p className="text-xs text-slate-400">
            Interactive hazard map · Confidence audit · Geo distribution · System health
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {/* Data mode filter */}
          <div className="flex items-center gap-1 rounded-xl border border-navy-700 bg-navy-900 p-1 text-xs">
            {[
              { id: 'all', label: 'All Data' },
              { id: 'real', label: 'Real Only' },
              { id: 'simulation', label: 'Simulation' },
            ].map((m) => (
              <button
                key={m.id}
                type="button"
                onClick={() => setMode(m.id)}
                className={`rounded-lg px-2.5 py-1 font-bold transition ${
                  mode === m.id
                    ? m.id === 'simulation'
                      ? 'bg-violet-500 text-white'
                      : m.id === 'real'
                      ? 'bg-emerald-600 text-white'
                      : 'bg-amber-500 text-navy-950'
                    : 'text-slate-300 hover:text-white'
                }`}
              >
                {m.label}
              </button>
            ))}
          </div>

          <button type="button" onClick={handleSweepExpired} className="btn-ghost text-xs">
            <Timer className="h-3.5 w-3.5" />
            Sweep Expired
          </button>
          <button type="button" onClick={loadAll} className="btn-ghost text-xs" disabled={loading}>
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
        </div>
      </div>

      {msg && (
        <div
          className={`flex items-center justify-between rounded-xl border px-4 py-2.5 text-sm ${
            msg.type === 'error'
              ? 'border-red-500/50 bg-red-500/15 text-red-200'
              : msg.type === 'success'
              ? 'border-emerald-500/50 bg-emerald-500/15 text-emerald-200'
              : 'border-cyan-500/40 bg-cyan-500/10 text-cyan-200'
          }`}
        >
          <span>{msg.text}</span>
          <button type="button" onClick={() => setMsg(null)} className="text-xs font-bold">
            Dismiss
          </button>
        </div>
      )}

      {/* KPI Cards */}
      <div className="grid grid-cols-2 gap-3 md:grid-cols-5">
        <div className="panel p-4">
          <div className="text-[10px] font-bold uppercase tracking-wider text-slate-400">Active Hazards</div>
          <div className="mt-1 font-mono text-2xl font-black text-amber-400">{counts.active ?? 0}</div>
        </div>
        <div className="panel p-4">
          <div className="text-[10px] font-bold uppercase tracking-wider text-slate-400">Resolved / Cleared</div>
          <div className="mt-1 font-mono text-2xl font-black text-emerald-400">
            {(counts.resolved ?? 0) + (counts.cleared ?? 0)}
          </div>
          <div className="text-[10px] text-slate-500">Expired: {counts.expired ?? 0}</div>
        </div>
        <div className="panel p-4">
          <div className="text-[10px] font-bold uppercase tracking-wider text-slate-400">Avg Confidence</div>
          <div className="mt-1 font-mono text-2xl font-black text-cyan-300">
            {Math.round((overview?.avg_active_confidence || 0) * 100)}%
          </div>
        </div>
        <div className="panel p-4">
          <div className="text-[10px] font-bold uppercase tracking-wider text-slate-400">Warnings Issued</div>
          <div className="mt-1 font-mono text-2xl font-black text-orange-400">
            {counts.total_warnings_delivered ?? 0}
          </div>
        </div>
        <div className="panel p-4">
          <div className="text-[10px] font-bold uppercase tracking-wider text-slate-400">Hazard Reports</div>
          <div className="mt-1 font-mono text-2xl font-black text-slate-100">
            {counts.total_reports ?? 0}
          </div>
          <div className="text-[10px] text-slate-500">Drivers: {counts.registered_drivers ?? 0}</div>
        </div>
      </div>

      {/* Section tabs */}
      <div className="flex flex-wrap gap-1 rounded-xl border border-navy-700 bg-navy-900 p-1 w-fit">
        {[
          { id: 'map', label: 'Map & Hazards', icon: MapIcon },
          { id: 'analytics', label: 'Analytics & Geo', icon: BarChart3 },
          { id: 'reports', label: 'Audit Reports', icon: Activity },
          { id: 'system', label: 'System & Config', icon: Server },
        ].map((s) => {
          const Icon = s.icon;
          return (
            <button
              key={s.id}
              type="button"
              onClick={() => setSection(s.id)}
              className={`flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-bold transition ${
                section === s.id ? 'bg-navy-700 text-amber-300' : 'text-slate-300 hover:text-white'
              }`}
            >
              <Icon className="h-3.5 w-3.5" />
              {s.label}
            </button>
          );
        })}
      </div>

      {/* ============== MAP & HAZARDS ============== */}
      {section === 'map' && (
        <div className="grid gap-5 lg:grid-cols-3">
          <div className="space-y-4 lg:col-span-2">
            <div className="panel p-3">
              <div className="mb-2 flex flex-wrap items-center justify-between gap-2 px-1">
                <span className="text-xs font-bold uppercase tracking-wider text-slate-200">
                  Interactive Hazard Map ({allHazards.length})
                </span>
                <div className="flex items-center gap-2 text-xs">
                  <select
                    value={statusFilter}
                    onChange={(e) => setStatusFilter(e.target.value)}
                    className="rounded-lg border border-navy-600 bg-navy-950 px-2 py-1 text-xs text-slate-200"
                  >
                    <option value="active">Active</option>
                    <option value="cleared">Cleared</option>
                    <option value="resolved">Resolved</option>
                    <option value="expired">Expired</option>
                    <option value="all">All Statuses</option>
                  </select>
                  <select
                    value={minConf}
                    onChange={(e) => setMinConf(parseFloat(e.target.value))}
                    className="rounded-lg border border-navy-600 bg-navy-950 px-2 py-1 text-xs text-slate-200"
                  >
                    <option value={0}>Any Confidence</option>
                    <option value={0.5}>≥ 50% Confidence</option>
                    <option value={0.75}>≥ 75% Confidence</option>
                  </select>
                </div>
              </div>
              <HazardMap
                hazards={allHazards}
                geoClusters={analytics?.geo_distribution || []}
                heightClass="h-[430px]"
                autoFit={allHazards.length > 0}
                onSelectHazard={(h) => inspectHazard(h.id)}
              />
            </div>

            {/* Table */}
            <div className="panel p-4 overflow-x-auto">
              <h3 className="mb-3 text-sm font-bold uppercase tracking-wider text-white">
                Hazards ({statusFilter})
              </h3>
              {allHazards.length === 0 ? (
                <p className="py-4 text-center text-xs text-slate-400">
                  No hazards match the selected filter.
                </p>
              ) : (
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-navy-700 text-[10px] uppercase tracking-wider text-slate-400">
                    <tr>
                      <th className="pb-2 pr-3">ID & Type</th>
                      <th className="pb-2 pr-3">Source</th>
                      <th className="pb-2 pr-3">Severity</th>
                      <th className="pb-2 pr-3">Status</th>
                      <th className="pb-2 pr-3">Confidence</th>
                      <th className="pb-2 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-navy-800">
                    {allHazards.map((h) => (
                      <tr key={h.id} className="hover:bg-navy-850/60">
                        <td className="py-2.5 pr-3">
                          <div className="font-bold text-white">
                            #{h.id} {HAZARD_TYPE_LABELS[h.hazard_type] || h.hazard_type}
                          </div>
                          <div className="text-[11px] text-slate-400">
                            {h.road_name || `${h.lat.toFixed(4)}, ${h.lng.toFixed(4)}`}
                          </div>
                        </td>
                        <td className="py-2.5 pr-3">
                          <DataSourceBadge isSimulation={h.is_simulation} />
                        </td>
                        <td className="py-2.5 pr-3">
                          <SeverityBadge severity={h.severity} />
                        </td>
                        <td className="py-2.5 pr-3">
                          <HazardStatusBadge status={h.status} />
                        </td>
                        <td className="py-2.5 pr-3">
                          <ConfidenceMeter confidence={h.confidence} compact />
                        </td>
                        <td className="py-2.5 text-right whitespace-nowrap space-x-1.5">
                          <button
                            type="button"
                            onClick={() => inspectHazard(h.id)}
                            className="btn-ghost px-2 py-1 text-[11px]"
                          >
                            Inspect
                          </button>
                          {h.status === 'active' && (
                            <button
                              type="button"
                              onClick={() => handleResolve(h.id)}
                              className="btn-success px-2 py-1 text-[11px]"
                            >
                              Resolve
                            </button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          </div>

          {/* Detail Inspector */}
          <div className="panel p-5 h-fit">
            <div className="mb-3 flex items-center gap-2">
              <ShieldAlert className="h-5 w-5 text-amber-400" />
              <h3 className="font-bold text-white">Hazard Confidence Inspector</h3>
            </div>
            {!selectedHazardDetail ? (
              <p className="text-xs text-slate-400">
                Select any hazard on the map or click <strong>Inspect</strong> in the table to view its explainable confidence breakdown, heading, and audit trail.
              </p>
            ) : (
              <div className="space-y-4 text-xs">
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-base font-black text-white">
                      #{selectedHazardDetail.hazard.id}{' '}
                      {HAZARD_TYPE_LABELS[selectedHazardDetail.hazard.hazard_type]}
                    </span>
                    <DataSourceBadge isSimulation={selectedHazardDetail.hazard.is_simulation} />
                  </div>
                  <p className="mt-1 text-slate-400">{selectedHazardDetail.hazard.road_name}</p>
                  <p className="mt-0.5 font-mono text-[11px] text-slate-500">
                    Heading: {formatHeading(selectedHazardDetail.hazard.heading_deg)} · Warnings delivered:{' '}
                    {selectedHazardDetail.warnings_delivered}
                  </p>
                </div>

                <div>
                  <div className="mb-1 font-bold text-slate-200">Confidence Score Breakdown</div>
                  <ConfidenceMeter confidence={selectedHazardDetail.hazard.confidence} />
                  <div className="panel-muted mt-2 grid grid-cols-2 gap-2 p-2.5 font-mono text-[11px]">
                    {Object.entries(selectedHazardDetail.hazard.confidence_breakdown || {}).map(([k, v]) => (
                      <div key={k} className="flex justify-between gap-2">
                        <span className="text-slate-400">{k.replace(/_/g, ' ')}</span>
                        <span className="font-bold text-slate-100">{v}</span>
                      </div>
                    ))}
                  </div>
                </div>

                <div>
                  <div className="mb-2 font-bold text-slate-200">
                    Event Audit Trail ({selectedHazardDetail.reports.length})
                  </div>
                  <div className="max-h-52 space-y-2 overflow-y-auto pr-1">
                    {selectedHazardDetail.reports.map((rep) => (
                      <div key={rep.id} className="panel-muted p-2.5">
                        <div className="flex items-center justify-between">
                          <span className="font-bold uppercase text-amber-300">{rep.action}</span>
                          <span className="font-mono text-[10px] text-slate-400">{rep.actor_tag}</span>
                        </div>
                        <p className="mt-0.5 text-slate-300">{rep.note}</p>
                        <p className="mt-0.5 font-mono text-[10px] text-slate-500">
                          Confidence → {Math.round(rep.confidence_after * 100)}% ·{' '}
                          {new Date(rep.created_at).toLocaleTimeString()}
                        </p>
                      </div>
                    ))}
                  </div>
                </div>

                {selectedHazardDetail.hazard.status === 'active' && (
                  <button
                    type="button"
                    onClick={() => handleResolve(selectedHazardDetail.hazard.id)}
                    className="btn-success w-full text-xs"
                  >
                    <CheckCircle2 className="h-4 w-4" />
                    Mark Hazard Resolved
                  </button>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      {/* ============== ANALYTICS & GEO ============== */}
      {section === 'analytics' && (
        <div className="grid gap-5 md:grid-cols-2">
          <div className="panel p-5">
            <h3 className="mb-4 text-sm font-bold uppercase tracking-wider text-white">Hazards by Type</h3>
            <BarList items={analytics?.by_type} labelKey="type" valueKey="count" colorClass="bg-amber-400" />
          </div>
          <div className="panel p-5">
            <h3 className="mb-4 text-sm font-bold uppercase tracking-wider text-white">Confidence Distribution</h3>
            <BarList
              items={analytics?.confidence_distribution}
              labelKey="bucket"
              valueKey="count"
              colorClass="bg-emerald-400"
            />
          </div>
          <div className="panel p-5">
            <h3 className="mb-4 text-sm font-bold uppercase tracking-wider text-white">Severity Breakdown</h3>
            <BarList items={analytics?.by_severity} labelKey="severity" valueKey="count" colorClass="bg-orange-400" />
          </div>
          <div className="panel p-5">
            <h3 className="mb-4 text-sm font-bold uppercase tracking-wider text-white">
              Warnings by Direction Match
            </h3>
            <BarList
              items={analytics?.warnings_by_direction}
              labelKey="direction_match"
              valueKey="count"
              colorClass="bg-cyan-400"
              emptyText="No warning delivery events yet."
            />
          </div>
          <div className="panel p-5 md:col-span-2">
            <h3 className="mb-3 text-sm font-bold uppercase tracking-wider text-white">
              Geographic Hazard Distribution (~5.5 km clusters)
            </h3>
            {!analytics?.geo_distribution?.length ? (
              <p className="text-xs text-slate-400">No geographic clusters yet for this mode.</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-navy-700 text-[10px] uppercase text-slate-400">
                    <tr>
                      <th className="pb-2 pr-4">Grid Center</th>
                      <th className="pb-2 pr-4">Sample Corridor</th>
                      <th className="pb-2 pr-4">Total</th>
                      <th className="pb-2 pr-4">Active</th>
                      <th className="pb-2">Avg Confidence</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-navy-800">
                    {analytics.geo_distribution.map((g, i) => (
                      <tr key={i} className="text-slate-200">
                        <td className="py-2 pr-4 font-mono">
                          {g.lat.toFixed(3)}, {g.lng.toFixed(3)}
                        </td>
                        <td className="py-2 pr-4">{g.sample_road}</td>
                        <td className="py-2 pr-4 font-bold">{g.count}</td>
                        <td className="py-2 pr-4 font-bold text-amber-300">{g.active}</td>
                        <td className="py-2">
                          <ConfidenceMeter confidence={g.avg_confidence} compact />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}

      {/* ============== AUDIT REPORTS ============== */}
      {section === 'reports' && (
        <div className="panel p-5 overflow-x-auto">
          <h3 className="mb-3 text-sm font-bold uppercase tracking-wider text-white">
            Recent Hazard Reports & Lifecycle Events
          </h3>
          {!overview?.recent_reports?.length ? (
            <p className="py-6 text-center text-xs text-slate-400">No reports logged yet for this mode.</p>
          ) : (
            <table className="w-full text-left text-xs">
              <thead className="border-b border-navy-700 text-[10px] uppercase tracking-wider text-slate-400">
                <tr>
                  <th className="pb-2 pr-3">Time</th>
                  <th className="pb-2 pr-3">Hazard</th>
                  <th className="pb-2 pr-3">Action</th>
                  <th className="pb-2 pr-3">Actor Tag</th>
                  <th className="pb-2 pr-3">Mode</th>
                  <th className="pb-2 pr-3">Confidence</th>
                  <th className="pb-2">Note</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-navy-800">
                {overview.recent_reports.map((r) => (
                  <tr key={r.id} className="text-slate-200">
                    <td className="py-2.5 pr-3 font-mono text-[11px] text-slate-400 whitespace-nowrap">
                      {new Date(r.created_at).toLocaleString()}
                    </td>
                    <td className="py-2.5 pr-3 font-bold">
                      #{r.hazard_id} {HAZARD_TYPE_LABELS[r.hazard_type] || r.hazard_type}
                    </td>
                    <td className="py-2.5 pr-3 uppercase font-semibold text-amber-300">{r.action}</td>
                    <td className="py-2.5 pr-3 font-mono text-slate-300">{r.actor_tag}</td>
                    <td className="py-2.5 pr-3"><DataSourceBadge isSimulation={r.is_simulation} /></td>
                    <td className="py-2.5 pr-3 font-mono">{Math.round(r.confidence_after * 100)}%</td>
                    <td className="py-2.5 text-slate-400">{r.note}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      )}

      {/* ============== SYSTEM & CONFIG ============== */}
      {section === 'system' && systemHealth && (
        <div className="grid gap-5 lg:grid-cols-2">
          <div className="space-y-4">
            <div className="panel p-5">
              <div className="mb-3 flex items-center gap-2">
                <Database className="h-5 w-5 text-emerald-400" />
                <h3 className="font-bold text-white">System Health & Privacy Audit</h3>
              </div>
              <div className="grid grid-cols-2 gap-3 text-xs">
                <div className="panel-muted p-3">
                  <div className="text-slate-400">API Status</div>
                  <div className="mt-1 font-bold uppercase text-emerald-300">{systemHealth.status}</div>
                </div>
                <div className="panel-muted p-3">
                  <div className="text-slate-400">Uptime</div>
                  <div className="mt-1 font-mono font-bold text-white">{systemHealth.uptime_seconds}s</div>
                </div>
                <div className="panel-muted p-3">
                  <div className="text-slate-400">SQLite Integrity</div>
                  <div className="mt-1 font-mono font-bold text-emerald-300">
                    {systemHealth.database.integrity} ({systemHealth.database.size_kb} KB)
                  </div>
                </div>
                <div className="panel-muted p-3">
                  <div className="text-slate-400">Active WebSockets</div>
                  <div className="mt-1 font-mono font-bold text-cyan-300">
                    {systemHealth.realtime.active_ws_connections} ({systemHealth.realtime.ws_messages_sent} msgs)
                  </div>
                </div>
                <div className="panel-muted p-3">
                  <div className="text-slate-400">Ephemeral Pings</div>
                  <div className="mt-1 font-mono font-bold text-white">
                    {systemHealth.counters.pings_processed}
                  </div>
                </div>
                <div className="panel-muted p-3">
                  <div className="text-slate-400">Journey Tracks Stored</div>
                  <div className="mt-1 font-bold text-emerald-300">NONE (FALSE)</div>
                </div>
              </div>
            </div>
          </div>

          {configDraft && (
            <form onSubmit={handleSaveConfig} className="panel p-5 space-y-3">
              <div className="flex items-center gap-2">
                <Settings className="h-5 w-5 text-amber-400" />
                <h3 className="font-bold text-white">Hazard Intelligence Parameters</h3>
              </div>
              <div className="grid grid-cols-2 gap-3 text-xs">
                {[
                  ['reaction_time_s', 'Reaction Time (s)', 0.1],
                  ['braking_decel_ms2', 'Braking Decel (m/s²)', 0.5],
                  ['safety_margin_m', 'Safety Margin (m)', 5],
                  ['min_warning_distance_m', 'Min Warning Dist (m)', 10],
                  ['duplicate_radius_m', 'Duplicate Radius (m)', 10],
                  ['forward_cone_deg', 'Forward Cone (°)', 5],
                  ['same_direction_deg', 'Same Direction Tol (°)', 5],
                  ['base_expiry_minutes', 'Base Expiry (min)', 5],
                  ['clearance_votes_to_resolve', 'Clearance Votes Needed', 1],
                  ['stationary_duration_s', 'Stationary Trigger (s)', 5],
                ].map(([key, label, step]) => (
                  <div key={key}>
                    <label className="label-dark">{label}</label>
                    <input
                      type="number"
                      step={step}
                      value={configDraft[key] ?? ''}
                      onChange={(e) =>
                        setConfigDraft((prev) => ({ ...prev, [key]: parseFloat(e.target.value) || 0 }))
                      }
                      className="input-dark py-2 text-xs font-mono"
                    />
                  </div>
                ))}
              </div>
              <button type="submit" className="btn-primary w-full text-xs">
                Save Intelligence Configuration
              </button>
            </form>
          )}
        </div>
      )}
    </div>
  );
}
