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
    <div className="flex min-h-screen flex-col items-center justify-center bg-gradient-to-br from-brand-navy via-brand-navyDeep to-[#0d1526] px-4">
      <div className="card-surface flex flex-col items-center gap-5 px-10 py-9">
        <svg className="h-10 w-10 animate-spin text-brand-orange" viewBox="0 0 24 24" fill="none">
          <circle className="opacity-20" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="3" />
          <path className="opacity-90" d="M12 2a10 10 0 019.54 7" stroke="currentColor" strokeWidth="3" strokeLinecap="round" />
        </svg>
        <div className="text-center">
          <div className="text-base font-semibold text-brand-navy">V6 Chat si sta svegliando</div>
          <p className="mt-1 text-sm text-brand-muted">
            {slow
              ? 'Un attimo ancora: ci sta mettendo più del solito, il server si sta riprendendo.'
              : 'Il server si sta avviando: appena è pronto puoi scrivere subito.'}
          </p>
        </div>
      </div>
    </div>
  );
}
