import {
  Activity,
  FlaskConical,
  LayoutDashboard,
  LogIn,
  LogOut,
  Navigation,
  ShieldAlert,
  Wifi,
  WifiOff,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useLive } from '../context/LiveContext';

export function Navbar({ activeTab, onTabChange }) {
  const { user, logout } = useAuth();
  const { wsStatus, apiStatus, hazards } = useLive();

  const realCount = hazards.filter((h) => !h.is_simulation).length;
  const simCount = hazards.filter((h) => h.is_simulation).length;

  const tabs = [
    { id: 'driver', label: 'Driver App', icon: Navigation },
    { id: 'simulation', label: 'Simulation Mode', icon: FlaskConical },
    { id: 'admin', label: 'Admin Dashboard', icon: LayoutDashboard },
  ];

  return (
    <header className="sticky top-0 z-[500] border-b border-navy-700/80 bg-navy-950/95 backdrop-blur-md">
      <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-3 px-4 py-3">
        {/* Brand */}
        <button
          type="button"
          onClick={() => onTabChange('driver')}
          className="flex items-center gap-2.5 text-left focus:outline-none"
        >
          <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-gradient-to-br from-amber-400 to-orange-600 text-navy-950 shadow-md shadow-amber-500/20">
            <ShieldAlert className="h-6 w-6" />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <span className="text-lg font-black tracking-wider text-white">MUNNARI</span>
              <span className="hidden rounded border border-amber-400/40 bg-amber-500/15 px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-widest text-amber-300 sm:inline">
                Road Safety
              </span>
            </div>
            <p className="hidden text-[10px] font-medium text-slate-400 sm:block">
              Stopped-Vehicle Early Warning · Software-Only
            </p>
          </div>
        </button>

        {/* Primary nav */}
        <nav className="flex items-center gap-1 rounded-xl border border-navy-700 bg-navy-900 p-1">
          {tabs.map((tab) => {
            const Icon = tab.icon;
            const active = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => onTabChange(tab.id)}
                className={`flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-bold transition ${
                  active
                    ? tab.id === 'simulation'
                      ? 'bg-violet-500 text-white shadow'
                      : 'bg-amber-500 text-navy-950 shadow'
                    : 'text-slate-300 hover:bg-navy-800 hover:text-white'
                }`}
              >
                <Icon className="h-3.5 w-3.5" />
                <span className="hidden sm:inline">{tab.label}</span>
              </button>
            );
          })}
        </nav>

        {/* Live status & user */}
        <div className="flex items-center gap-2.5">
          <div className="hidden items-center gap-2 rounded-lg border border-navy-700 bg-navy-900 px-2.5 py-1.5 text-[11px] font-semibold lg:flex">
            <Activity className="h-3.5 w-3.5 text-amber-400" />
            <span className="text-emerald-300">{realCount} real</span>
            <span className="text-slate-600">|</span>
            <span className="text-violet-300">{simCount} sim</span>
          </div>

          <div
            className={`flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-[11px] font-bold ${
              wsStatus === 'connected' && apiStatus === 'online'
                ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300'
                : 'border-red-500/40 bg-red-500/15 text-red-300'
            }`}
            title={`API: ${apiStatus} · WebSocket: ${wsStatus}`}
          >
            {wsStatus === 'connected' && apiStatus === 'online' ? (
              <Wifi className="h-3.5 w-3.5" />
            ) : (
              <WifiOff className="h-3.5 w-3.5" />
            )}
            <span className="hidden sm:inline">
              {wsStatus === 'connected' && apiStatus === 'online' ? 'LIVE' : 'OFFLINE'}
            </span>
          </div>

          {user ? (
            <div className="flex items-center gap-2">
              <div className="hidden text-right md:block">
                <div className="text-xs font-bold text-slate-100 leading-tight">{user.full_name}</div>
                <div className="text-[10px] font-semibold uppercase tracking-wider text-amber-300">{user.role}</div>
              </div>
              <button
                type="button"
                onClick={logout}
                className="btn-ghost px-2.5 py-1.5 text-xs"
                title="Sign out"
              >
                <LogOut className="h-3.5 w-3.5" />
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => onTabChange('auth')}
              className="btn-primary px-3 py-1.5 text-xs"
            >
              <LogIn className="h-3.5 w-3.5" />
              Sign In
            </button>
          )}
        </div>
      </div>
    </header>
  );
}
