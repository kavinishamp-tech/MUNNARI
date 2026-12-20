/**
 * Web Speech API voice warning engine with priority & per-hazard cooldowns.
 */
const lastSpokenByKey = new Map();

export function isSpeechSupported() {
  return typeof window !== 'undefined' && 'speechSynthesis' in window;
}

export function speakWarning(message, { key = 'default', priority = 'normal', cooldownMs = 10000, enabled = true } = {}) {
  if (!enabled || !isSpeechSupported() || !message) return false;

  const now = Date.now();
  const prev = lastSpokenByKey.get(key) || 0;
  if (now - prev < cooldownMs) {
    return false;
  }

  try {
    if (priority === 'critical') {
      window.speechSynthesis.cancel();
    }
    const utter = new SpeechSynthesisUtterance(message);
    utter.lang = 'en-IN';
    utter.rate = priority === 'critical' ? 1.08 : 0.98;
    utter.pitch = priority === 'critical' ? 1.15 : 1.0;
    utter.volume = 1.0;
    window.speechSynthesis.speak(utter);
    lastSpokenByKey.set(key, now);
    return true;
  } catch {
    return false;
  }
}

export function stopSpeaking() {
  if (!isSpeechSupported()) return;
  try {
    window.speechSynthesis.cancel();
  } catch {
    // ignore
  }
}
