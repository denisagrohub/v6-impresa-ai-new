'use client';

import { useEffect, useState } from 'react';
import { defaultHomeserver, login, saveSession, type Session } from '@/lib/chat/matrix';
import { generaPassword, resetPasswordChat } from '@/lib/chat/ruoli';

interface Props {
  onLoggedIn: (session: Session) => void;
}

/* Invito via QR/link: #u=<utente>&p=<password> precompila le credenziali
 * (il QR del tavolo bianco punta qui). L'hash viene ripulito subito: le
 * credenziali non restano nella barra degli indirizzi. */
function credenzialiDaHash(): { utente: string; password: string } | null {
  if (typeof window === 'undefined') return null;
  const m = window.location.hash.match(/^#u=([^&]*)&p=([^&]*)$/);
  if (!m) return null;
  try {
    return { utente: decodeURIComponent(m[1]), password: decodeURIComponent(m[2]) };
  } catch {
    return null;
  }
}

export default function LoginScreen({ onLoggedIn }: Props) {
  const precompilate = typeof window === 'undefined' ? null : credenzialiDaHash();
  const [username, setUsername] = useState(precompilate?.utente || '');
  const [password, setPassword] = useState(precompilate?.password || '');
  const [invito, setInvito] = useState(!!precompilate);

  useEffect(() => {
    if (precompilate && typeof window !== 'undefined' && window.location.hash) {
      window.history.replaceState(null, '', window.location.pathname + window.location.search);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [reset, setReset] = useState(false);
  const [resetUtente, setResetUtente] = useState('');
  const [nuovaPassword, setNuovaPassword] = useState('');
  const [conferma, setConferma] = useState('');
  const [codiceTotp, setCodiceTotp] = useState('');
  const [resetStato, setResetStato] = useState<string | null>(null);
  const [resetInCorso, setResetInCorso] = useState(false);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      const session = await login(defaultHomeserver(), username.trim(), password);
      saveSession(session);
      onLoggedIn(session);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Accesso non riuscito');
    } finally {
      setLoading(false);
    }
  }

  async function handleReset(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setResetStato(null);
    if (nuovaPassword.length < 8) {
      setError('La nuova password deve avere almeno 8 caratteri.');
      return;
    }
    if (nuovaPassword !== conferma) {
      setError('Le due password non coincidono.');
      return;
    }
    setResetInCorso(true);
    const res = await resetPasswordChat(resetUtente.trim(), nuovaPassword, codiceTotp.trim());
    setResetInCorso(false);
    if (res.ok) {
      setResetStato('Password aggiornata: ora entra con la nuova password.');
      setUsername(resetUtente.trim());
      setPassword(nuovaPassword);
    } else {
      setError(res.error || 'Reset non riuscito');
    }
  }

  return (
    <div className="flex min-h-screen items-center justify-center bg-gradient-to-br from-violet-900 via-violet-950 to-[#1e1b4b] px-4 v6-chat-shell">
      <div className="w-full max-w-sm">
        <div className="mb-8 text-center">
          <div className="mx-auto mb-4 flex h-16 w-16 items-center justify-center rounded-2xl bg-violet-600 shadow-hover">
            <svg viewBox="0 0 24 24" className="h-8 w-8 text-white" fill="none" stroke="currentColor" strokeWidth="2">
              <path strokeLinecap="round" strokeLinejoin="round" d="M8 12h.01M12 12h.01M16 12h.01M21 12c0 4.418-4.03 8-9 8a9.86 9.86 0 01-4.255-.949L3 20l1.395-3.72C3.512 15.042 3 13.574 3 12c0-4.418 4.03-8 9-8s9 3.582 9 8z" />
            </svg>
          </div>
          <h1 className="text-2xl font-bold tracking-tight text-white">V6 Chat</h1>
          {invito ? (
            <p className="mt-1 text-sm text-white/80">
              Credenziali compilate dall'invito: controlla e premi Entra.
            </p>
          ) : (
            <p className="mt-1.5 text-sm text-white/60">Messaggistica aziendale del gruppo V6</p>
          )}
        </div>

        {reset ? (
          <form onSubmit={handleReset} className="card-surface space-y-4 p-6">
            <h2 className="text-lg font-bold text-violet-900">Password dimenticata</h2>
            <p className="text-sm text-brand-muted">
              Chiedi il codice a 6 cifre all'amministrazione (a voce o per telefono): ti serve per
              confermare il reset. Le sessioni attive su altri dispositivi verranno disconnesse.
            </p>
            <div>
              <label htmlFor="reset-utente" className="mb-1.5 block text-sm font-medium text-violet-900">
                Utente V6
              </label>
              <input
                id="reset-utente"
                type="text"
                autoComplete="username"
                className="input-field"
                placeholder="nome.cognome"
                value={resetUtente}
                onChange={(e) => setResetUtente(e.target.value)}
                required
              />
            </div>
            <div>
              <div className="mb-1.5 flex items-center justify-between">
                <label htmlFor="reset-password" className="block text-sm font-medium text-violet-900">
                  Nuova password
                </label>
                <button
                  type="button"
                  className="text-xs font-medium text-violet-600 hover:underline"
                  onClick={() => {
                    const p = generaPassword();
                    setNuovaPassword(p);
                    setConferma(p);
                  }}
                >
                  Genera una password sicura
                </button>
              </div>
              <input
                id="reset-password"
                type="password"
                autoComplete="new-password"
                className="input-field"
                placeholder="Almeno 8 caratteri"
                value={nuovaPassword}
                onChange={(e) => setNuovaPassword(e.target.value)}
                required
                minLength={8}
              />
            </div>
            <div>
              <label htmlFor="reset-conferma" className="mb-1.5 block text-sm font-medium text-violet-900">
                Conferma password
              </label>
              <input
                id="reset-conferma"
                type="password"
                autoComplete="new-password"
                className="input-field"
                value={conferma}
                onChange={(e) => setConferma(e.target.value)}
                required
              />
            </div>
            <div>
              <label htmlFor="reset-totp" className="mb-1.5 block text-sm font-medium text-violet-900">
                Codice amministrazione (TOTP)
              </label>
              <input
                id="reset-totp"
                type="text"
                inputMode="numeric"
                className="input-field tracking-widest"
                placeholder="000000"
                maxLength={6}
                value={codiceTotp}
                onChange={(e) => setCodiceTotp(e.target.value)}
                required
              />
            </div>

            {error && (
              <div className="rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-sm text-red-700">{error}</div>
            )}
            {resetStato && (
              <div className="rounded-lg border border-green-200 bg-green-50 px-3.5 py-2.5 text-sm text-green-700">{resetStato}</div>
            )}

            <button type="submit" className="btn-primary w-full" disabled={resetInCorso}>
              {resetInCorso ? 'Aggiorno la password…' : 'Aggiorna password'}
            </button>
            <button
              type="button"
              className="btn-ghost w-full"
              onClick={() => {
                setReset(false);
                setError(null);
                setResetStato(null);
              }}
            >
              Torna all'accesso
            </button>
          </form>
        ) : (
          <form onSubmit={handleSubmit} className="card-surface space-y-4 p-6">
          <div>
            <label htmlFor="username" className="mb-1.5 block text-sm font-medium text-violet-900">
              Utente V6
            </label>
            <input
              id="username"
              type="text"
              autoComplete="username"
              className="input-field"
              placeholder="nome.cognome"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              required
            />
          </div>
          <div>
            <label htmlFor="password" className="mb-1.5 block text-sm font-medium text-violet-900">
              Password
            </label>
            <input
              id="password"
              type="password"
              autoComplete="current-password"
              className="input-field"
              placeholder="La tua password V6"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              required
            />
          </div>

          {error && (
            <div className="rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-sm text-red-700">{error}</div>
          )}

          <button type="submit" className="btn-primary w-full" disabled={loading}>
            {loading ? 'Accesso in corso…' : 'Entra in V6 Chat'}
          </button>
        </form>
        )}

        {!reset && (
          <button
            type="button"
            className="mx-auto mt-3 block text-xs text-white/50 transition hover:text-white/80"
            onClick={() => {
              setReset(true);
              setError(null);
              setResetUtente(username);
            }}
          >
            Password dimenticata?
          </button>
        )}

        <p className="mt-6 text-center text-xs text-white/40">
          Accesso riservato ai membri autorizzati del gruppo V6
        </p>
      </div>
    </div>
  );
}
