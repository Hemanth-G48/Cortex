import { useState } from 'react';
import { Badge, Button, Checkbox, Field, Input } from '../../design/ui';
import type { PortswiggerSessionStatus } from '../../services/api';
import { fmtDate } from './helpers';

interface Props {
  session: PortswiggerSessionStatus | null;
  needsReverify: boolean;
  busy: boolean;
  /** Reverify or another plan action is running. */
  planBusy: boolean;
  reverifying: boolean;
  /** Resolves null when the sign-in worked (the form then closes), else the message to show under the form. */
  onLogin: (v: { email: string; password: string; remember: boolean }) => Promise<string | null>;
  onLogout: (clearCredentials: boolean) => void;
  onReverify: () => void;
}

/**
 * PortSwigger sign-in: lets the crawler verify auth-gated resource URLs. Only shown when it matters
 * (gated resources present, a session stored, or the form open), so generic plans stay quiet.
 */
export const PortswiggerStrip = ({ session, needsReverify, busy, planBusy, reverifying, onLogin, onLogout, onReverify }: Props) => {
  const [showConnect, setShowConnect] = useState(false);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [remember, setRemember] = useState(true);
  const [error, setError] = useState<string | null>(null);

  if (!needsReverify && !session?.configured && !showConnect) return null;
  const authed = session?.authenticated;

  const submit = async () => {
    if (!email.trim() || !password) { setError('Enter your PortSwigger email and password.'); return; }
    setError(null);
    const failure = await onLogin({ email: email.trim(), password, remember });
    if (failure === null) { setShowConnect(false); setPassword(''); } else setError(failure);
  };
  const openConnect = (prefill?: string) => { setEmail(prefill ?? email); setError(null); setShowConnect(true); };

  return (
    <div className="lp-session">
      {authed ? (
        <div className="lp-row">
          <Badge tone="success">CONNECTED</Badge>
          <span className="lp-small lp-grow">
            {session?.email}{session?.expires_at ? <> · expires {fmtDate(session.expires_at)}</> : ''}
          </span>
          {needsReverify ? (
            <Button size="sm" loading={reverifying} disabled={planBusy || busy} onClick={onReverify}>
              {reverifying ? 'Re-verifying…' : 'Re-verify gated resources'}
            </Button>
          ) : (
            <span className="lp-small">All resource URLs verified with your session</span>
          )}
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => onLogout(false)}>Sign out</Button>
        </div>
      ) : session?.configured ? (
        <div className="lp-row">
          <Badge tone="warning">SESSION EXPIRED</Badge>
          <span className="lp-small lp-grow">Credentials stored for {session.email}. Reconnect to verify gated URLs.</span>
          <Button size="sm" onClick={() => openConnect(session.email ?? undefined)}>Reconnect</Button>
          <Button size="sm" variant="ghost" onClick={() => onLogout(true)}>Disconnect</Button>
        </div>
      ) : (
        <div className="lp-row">
          <span className="lp-small lp-grow">Some resource URLs on this platform are sign-in-gated. Connect your own PortSwigger account to unlock and verify them.</span>
          <Button size="sm" variant="ghost" onClick={() => (showConnect ? setShowConnect(false) : openConnect())}>
            {showConnect ? 'Hide' : 'Connect PortSwigger account'}
          </Button>
        </div>
      )}

      {showConnect && (
        <form className="lp-form" onSubmit={(e) => { e.preventDefault(); void submit(); }} noValidate>
          <div className="lp-session-grid">
            <Field label="PortSwigger email">
              <Input type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="you@example.com" autoComplete="username" />
            </Field>
            <Field label="Password">
              <Input type="password" value={password} onChange={(e) => setPassword(e.target.value)} placeholder="••••••••" autoComplete="current-password" />
            </Field>
            <div className="lp-session-actions">
              <Button variant="primary" size="md" type="submit" loading={busy}>{busy ? 'Signing in…' : 'Sign in'}</Button>
              <Button variant="ghost" onClick={() => setShowConnect(false)}>Cancel</Button>
            </div>
          </div>
          <Checkbox
            checked={remember}
            onChange={(e) => setRemember(e.target.checked)}
            label="Store my credentials on this device (obfuscated) so an expired session can refresh automatically. Local single-user app only."
          />
        </form>
      )}
      {error && <p className="lp-error" role="alert">{error}</p>}
    </div>
  );
};
