import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { api } from '../lib/api';
import { createLiveSocket } from '../lib/ws';

const LiveContext = createContext(null);

export function LiveProvider({ children }) {
  const [hazards, setHazards] = useState([]);
  const [wsStatus, setWsStatus] = useState('connecting');
  const [apiStatus, setApiStatus] = useState('checking');
  const [publicConfig, setPublicConfig] = useState({
    reaction_time_s: 2.0,
    braking_decel_ms2: 4.5,
    safety_margin_m: 45,
    min_warning_distance_m: 150,
    max_warning_distance_m: 1200,
    forward_cone_deg: 65,
    stationary_speed_kmh: 3.0,
    stationary_duration_s: 25.0,
    clearance_votes_to_resolve: 2,
  });
  const [liveEvents, setLiveEvents] = useState([]);
  const [lastUpdated, setLastUpdated] = useState(null);
  const [networkError, setNetworkError] = useState(null);
  const [dataRevision, setDataRevision] = useState(0);
  const socketRef = useRef(null);

  const fetchHazards = useCallback(async () => {
    try {
      const res = await api.listHazards({ status: 'active', mode: 'all' });
      setHazards(res.hazards || []);
      setApiStatus('online');
      setNetworkError(null);
      setLastUpdated(new Date().toISOString());
    } catch (err) {
      setApiStatus('offline');
      setNetworkError(err.message);
    }
  }, []);

  useEffect(() => {
    fetchHazards();
    api
      .publicConfig()
      .then((cfg) => setPublicConfig(cfg))
      .catch(() => {});
  }, [fetchHazards]);

  useEffect(() => {
    const pushEvent = (msg) => {
      setLiveEvents((prev) => [{ ...msg, receivedAt: new Date().toISOString() }, ...prev].slice(0, 40));
    };

    socketRef.current = createLiveSocket({
      onStatus: setWsStatus,
      onMessage: (msg) => {
        if (!msg || !msg.type || msg.type === 'pong' || msg.type === 'connected') return;
        pushEvent(msg);
        setDataRevision((r) => r + 1);

        if (msg.type === 'hazard_created' || msg.type === 'hazard_updated') {
          const h = msg.payload?.hazard;
          if (h && h.status === 'active') {
            setHazards((prev) => {
              const idx = prev.findIndex((x) => x.id === h.id);
              if (idx >= 0) {
                const next = [...prev];
                next[idx] = h;
                return next;
              }
              return [h, ...prev];
            });
            setLastUpdated(new Date().toISOString());
          }
        } else if (msg.type === 'hazard_cleared') {
          const h = msg.payload?.hazard;
          if (h) {
            setHazards((prev) => prev.filter((x) => x.id !== h.id));
            setLastUpdated(new Date().toISOString());
          }
        } else if (msg.type === 'hazards_expired') {
          const ids = new Set(msg.payload?.hazard_ids || []);
          setHazards((prev) => prev.filter((x) => !ids.has(x.id)));
          setLastUpdated(new Date().toISOString());
        } else if (msg.type === 'simulation_reset') {
          setHazards((prev) => prev.filter((x) => !x.is_simulation));
          setLastUpdated(new Date().toISOString());
        }
      },
    });

    return () => {
      socketRef.current?.close();
    };
  }, []);

  return (
    <LiveContext.Provider
      value={{
        hazards,
        wsStatus,
        apiStatus,
        publicConfig,
        liveEvents,
        lastUpdated,
        networkError,
        dataRevision,
        refreshHazards: fetchHazards,
      }}
    >
      {children}
    </LiveContext.Provider>
  );
}

export function useLive() {
  const ctx = useContext(LiveContext);
  if (!ctx) throw new Error('useLive must be used inside LiveProvider');
  return ctx;
}
