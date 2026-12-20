import { useState } from 'react';
import { WifiOff } from 'lucide-react';
import { Navbar } from './components/Navbar';
import { AuthProvider } from './context/AuthContext';
import { LiveProvider, useLive } from './context/LiveContext';
import { AdminPage } from './pages/AdminPage';
import { AuthPage } from './pages/AuthPage';
import { DriverPage } from './pages/DriverPage';
import { SimulationPage } from './pages/SimulationPage';

function AppShell() {
  const { apiStatus, networkError, refreshHazards } = useLive();
  const [activeTab, setActiveTab] = useState('driver'); // driver | simulation | admin | auth
  const [returnTab, setReturnTab] = useState('driver');
  const [authHint, setAuthHint] = useState(null);

  const openAuth = (hint = null, nextTab = null) => {
    setAuthHint(hint);
    setReturnTab(nextTab || (activeTab === 'auth' ? 'driver' : activeTab));
    setActiveTab('auth');
  };

  return (
    <div className="flex min-h-screen flex-col bg-navy-950 text-slate-100">
      <Navbar
        activeTab={activeTab}
        onTabChange={(tab) => {
          setAuthHint(null);
          setActiveTab(tab);
        }}
      />

      {apiStatus === 'offline' && (
        <div className="border-b border-red-500/40 bg-red-950/90 px-4 py-2 text-xs text-red-100">
          <div className="mx-auto flex max-w-7xl items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <WifiOff className="h-4 w-4 text-red-400" />
              <span>{networkError || 'Backend API offline. Real-time warnings paused.'}</span>
            </div>
            <button type="button" onClick={refreshHazards} className="btn-ghost px-2.5 py-1 text-[11px]">
              Retry Connection
            </button>
          </div>
        </div>
      )}

      <main className="flex-1">
        {activeTab === 'driver' && (
          <DriverPage onRequireAuth={(hint) => openAuth(hint, 'driver')} />
        )}
        {activeTab === 'simulation' && <SimulationPage />}
        {activeTab === 'admin' && (
          <AdminPage onRequireAuth={(hint) => openAuth(hint, 'admin')} />
        )}
        {activeTab === 'auth' && (
          <AuthPage
            hintMessage={authHint}
            onSuccess={() => {
              setAuthHint(null);
              setActiveTab(returnTab);
            }}
          />
        )}
      </main>

      <footer className="border-t border-navy-800/80 bg-navy-950 px-4 py-4 text-center text-[11px] text-slate-500">
        MUNNARI — AI-Powered Early Warning System for Stopped Vehicles on Indian Roads · Software-Only · Privacy-First (Zero Journey History Stored)
      </footer>
    </div>
  );
}

export default function App() {
  return (
    <AuthProvider>
      <LiveProvider>
        <AppShell />
      </LiveProvider>
    </AuthProvider>
  );
}
