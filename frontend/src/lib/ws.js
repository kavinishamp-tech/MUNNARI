/**
 * Reconnecting WebSocket client for MUNNARI live events.
 */
export function createLiveSocket({ onMessage, onStatus }) {
  let ws = null;
  let closedByUser = false;
  let reconnectTimer = null;
  let pingTimer = null;
  let attempts = 0;

  function getUrl() {
    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    return `${protocol}//${window.location.host}/ws/live`;
  }

  function clearTimers() {
    if (reconnectTimer) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
    if (pingTimer) {
      clearInterval(pingTimer);
      pingTimer = null;
    }
  }

  function connect() {
    if (closedByUser) return;
    onStatus?.('connecting');
    try {
      ws = new WebSocket(getUrl());
    } catch {
      scheduleReconnect();
      return;
    }

    ws.onopen = () => {
      attempts = 0;
      onStatus?.('connected');
      pingTimer = setInterval(() => {
        if (ws && ws.readyState === WebSocket.OPEN) {
          ws.send('ping');
        }
      }, 25000);
    };

    ws.onmessage = (evt) => {
      try {
        const msg = JSON.parse(evt.data);
        onMessage?.(msg);
      } catch {
        // ignore non-JSON
      }
    };

    ws.onerror = () => {
      onStatus?.('error');
    };

    ws.onclose = () => {
      clearTimers();
      if (!closedByUser) {
        onStatus?.('disconnected');
        scheduleReconnect();
      }
    };
  }

  function scheduleReconnect() {
    attempts += 1;
    const delay = Math.min(15000, 1000 * Math.pow(1.6, Math.min(attempts, 6)));
    reconnectTimer = setTimeout(connect, delay);
  }

  connect();

  return {
    close() {
      closedByUser = true;
      clearTimers();
      try {
        ws?.close();
      } catch {
        // ignore
      }
    },
  };
}
