import { useState } from 'react';
import { AlertCircle, CheckCircle2, Lock, ShieldCheck, UserPlus } from 'lucide-react';
import { useAuth } from '../context/AuthContext';

export function AuthPage({ onSuccess, hintMessage = null }) {
  const { login, register } = useAuth();
  const [mode, setMode] = useState('login');
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [privacyConsent, setPrivacyConsent] = useState(false);
  const [locationSharing, setLocationSharing] = useState(true);
  const [autoDetect, setAutoDetect] = useState(true);
  const [voiceWarnings, setVoiceWarnings] = useState(true);
  const [anonymousReporting, setAnonymousReporting] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState(null);

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      if (mode === 'login') {
        await login(email, password);
      } else {
        if (!privacyConsent) {
          setError('You must provide privacy consent to create a driver account.');
          setSubmitting(false);
          return;
        }
        await register({
          full_name: fullName,
          email,
          password,
          privacy_consent: privacyConsent,
          location_sharing_enabled: locationSharing,
          auto_detect_enabled: autoDetect,
          voice_warnings_enabled: voiceWarnings,
          anonymous_reporting: anonymousReporting,
        });
      }
      onSuccess?.();
    } catch (err) {
      setError(err.message);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="mx-auto max-w-4xl px-4 py-8">
      <div className="grid gap-6 md:grid-cols-5">
        {/* Form card */}
        <div className="panel p-6 md:col-span-3">
          <div className="mb-5 flex items-center gap-2 rounded-xl border border-navy-700 bg-navy-950 p-1">
            <button
              type="button"
              onClick={() => {
                setMode('login');
                setError(null);
              }}
              className={`flex-1 rounded-lg py-2 text-sm font-bold transition ${
                mode === 'login' ? 'bg-amber-500 text-navy-950' : 'text-slate-300 hover:text-white'
              }`}
            >
              Sign In
            </button>
            <button
              type="button"
              onClick={() => {
                setMode('register');
                setError(null);
              }}
              className={`flex-1 rounded-lg py-2 text-sm font-bold transition ${
                mode === 'register' ? 'bg-amber-500 text-navy-950' : 'text-slate-300 hover:text-white'
              }`}
            >
              Register Driver
            </button>
          </div>

          {hintMessage && (
            <div className="mb-4 flex items-start gap-2 rounded-xl border border-cyan-500/40 bg-cyan-500/10 p-3 text-xs text-cyan-200">
              <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0" />
              <span>{hintMessage}</span>
            </div>
          )}

          {error && (
            <div className="mb-4 flex items-start gap-2 rounded-xl border border-red-500/50 bg-red-500/15 p-3 text-sm text-red-200">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          <form onSubmit={handleSubmit} className="space-y-4">
            {mode === 'register' && (
              <div>
                <label className="label-dark">Full Name</label>
                <input
                  type="text"
                  required
                  value={fullName}
                  onChange={(e) => setFullName(e.target.value)}
                  placeholder="e.g., Arjun Kumar"
                  className="input-dark"
                />
              </div>
            )}

            <div>
              <label className="label-dark">Email Address</label>
              <input
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="driver@example.com"
                className="input-dark"
              />
            </div>

            <div>
              <label className="label-dark">Password</label>
              <input
                type="password"
                required
                minLength={6}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Minimum 6 characters"
                className="input-dark"
              />
            </div>

            {mode === 'register' && (
              <div className="panel-muted space-y-2.5 p-3.5 text-xs text-slate-300">
                <div className="font-bold uppercase tracking-wider text-amber-300">
                  Privacy & Consent Controls
                </div>
                <label className="flex cursor-pointer items-start gap-2.5">
                  <input
                    type="checkbox"
                    checked={privacyConsent}
                    onChange={(e) => setPrivacyConsent(e.target.checked)}
                    className="mt-0.5 h-4 w-4 accent-amber-500"
                  />
                  <span>
                    <strong className="text-white">Required:</strong> I consent to local motion processing and uploading only hazard events (no complete journey histories are stored).
                  </span>
                </label>
                <label className="flex cursor-pointer items-center gap-2.5">
                  <input
                    type="checkbox"
                    checked={locationSharing}
                    onChange={(e) => setLocationSharing(e.target.checked)}
                    className="h-4 w-4 accent-amber-500"
                  />
                  <span>Enable ephemeral location checks for nearby hazard warnings</span>
                </label>
                <label className="flex cursor-pointer items-center gap-2.5">
                  <input
                    type="checkbox"
                    checked={autoDetect}
                    onChange={(e) => setAutoDetect(e.target.checked)}
                    className="h-4 w-4 accent-amber-500"
                  />
                  <span>Enable on-device stopped-vehicle anomaly detection</span>
                </label>
                <label className="flex cursor-pointer items-center gap-2.5">
                  <input
                    type="checkbox"
                    checked={voiceWarnings}
                    onChange={(e) => setVoiceWarnings(e.target.checked)}
                    className="h-4 w-4 accent-amber-500"
                  />
                  <span>Enable Web Speech voice warnings</span>
                </label>
                <label className="flex cursor-pointer items-center gap-2.5">
                  <input
                    type="checkbox"
                    checked={anonymousReporting}
                    onChange={(e) => setAnonymousReporting(e.target.checked)}
                    className="h-4 w-4 accent-amber-500"
                  />
                  <span>Hide my identity behind a pseudonymous tag on hazard reports</span>
                </label>
              </div>
            )}

            <button type="submit" disabled={submitting} className="btn-primary w-full py-3">
              {mode === 'login' ? (
                <>
                  <Lock className="h-4 w-4" />
                  {submitting ? 'Signing in…' : 'Sign In to MUNNARI'}
                </>
              ) : (
                <>
                  <UserPlus className="h-4 w-4" />
                  {submitting ? 'Creating account…' : 'Create Driver Account'}
                </>
              )}
            </button>
          </form>

          {mode === 'login' && (
            <div className="mt-5 rounded-xl border border-navy-700 bg-navy-950/70 p-3 text-xs text-slate-400">
              <div className="font-bold text-slate-200">Operations Admin Access</div>
              <p className="mt-1">
                Seeded admin account: <code className="text-amber-300">admin@munnari.in</code> /{' '}
                <code className="text-amber-300">MunnariAdmin@2027</code>
              </p>
              <button
                type="button"
                onClick={() => {
                  setEmail('admin@munnari.in');
                  setPassword('MunnariAdmin@2027');
                }}
                className="mt-2 text-xs font-semibold text-cyan-400 hover:underline"
              >
                Fill admin credentials
              </button>
            </div>
          )}
        </div>

        {/* Privacy pillar sidebar */}
        <div className="space-y-4 md:col-span-2">
          <div className="panel p-5">
            <div className="mb-3 flex items-center gap-2 text-emerald-400">
              <ShieldCheck className="h-5 w-5" />
              <h3 className="font-bold text-white">Privacy by Architecture</h3>
            </div>
            <ul className="space-y-2.5 text-xs leading-relaxed text-slate-300">
              {[
                'Zero journey histories stored in the database.',
                'GPS speed & DeviceMotion anomaly analysis runs locally in browser memory.',
                'Only explicit or confirmed hazard events are uploaded.',
                'Driver names and emails are never shown on public hazard maps.',
                'Real-world reports and simulation events are strictly isolated.',
              ].map((item) => (
                <li key={item} className="flex items-start gap-2">
                  <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-400" />
                  <span>{item}</span>
                </li>
              ))}
            </ul>
          </div>
          <div className="panel p-5 text-xs text-slate-400">
            <div className="font-bold text-slate-200">Software-Only Platform</div>
            <p className="mt-1.5 leading-relaxed">
              MUNNARI uses only standard smartphone capabilities — Browser Geolocation, DeviceMotion, Web Speech API, Leaflet/OpenStreetMap, and WebSockets. No external IoT hardware required.
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}
