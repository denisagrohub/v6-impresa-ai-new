'use client';

import { useEffect, useState } from 'react';

interface Props {
  homeserver: string;
  children: React.ReactNode;
}

const EXTRA_MESSAGES_AT_MS = 10000;

export default function WarmupGate({ homeserver, children }: Props) {
  const [ready, setReady] = useState(false);
  const [slow, setSlow] = useState(false);

  useEffect(() => {
    let cancelled = false;
    let retryTimer: number | undefined;

    const ping = async () => {
      try {
        const res = await fetch(`${homeserver}/_matrix/client/versions`, { method: 'GET' });
        if (!cancelled && res.ok) {
          setReady(true);
        } else if (!cancelled) {
          retryTimer = window.setTimeout(ping, 2000);
        }
      } catch {
        if (!cancelled) retryTimer = window.setTimeout(ping, 2000);
      }
    };

    ping();
    const slowTimer = window.setTimeout(() => !cancelled && setSlow(true), EXTRA_MESSAGES_AT_MS);

    return () => {
      cancelled = true;
      window.clearTimeout(retryTimer);
      window.clearTimeout(slowTimer);
    };
  }, [homeserver]);

  if (ready) return <>{children}</>;

  return (
    <div className="flex min-h-[100dvh] flex-col items-center justify-center overflow-hidden bg-gradient-to-br from-violet-900 via-violet-950 to-[#1e1b4b] px-4 v6-chat-shell">
      <div className="flex flex-col items-center gap-7">
        <div className="flex items-baseline select-none" aria-label="V6 Chat">
          <span className="v6-letter text-6xl font-black tracking-tight text-white">V</span>
          <span className="v6-letter text-6xl font-black tracking-tight text-white" style={{ animationDelay: '0.3s' }}>
            6
          </span>
          <span
            className="v6-letter ml-3 text-4xl font-bold tracking-tight text-violet-600"
            style={{ animationDelay: '0.6s' }}
          >
            Chat
          </span>
        </div>

        <div className="h-1 w-44 overflow-hidden rounded-full bg-white/10">
          <div className="v6-bar h-full rounded-full bg-violet-600" />
        </div>

        <p className="max-w-xs text-center text-sm text-white/50">
          {slow
            ? 'Un attimo ancora: ci sta mettendo più del solito, il server si sta riprendendo.'
            : 'Il server si sta avviando: appena è pronto puoi scrivere subito.'}
        </p>
      </div>
    </div>
  );
}
