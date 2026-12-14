'use client';

import { useEffect, useRef } from 'react';
import { createRoot } from 'react-dom/client';

type OpzioniConferma = {
  titolo: string;
  testo: string;
  conferma?: string;
  pericoloso?: boolean;
};

function PannelloConferma({
  opzioni,
  risolvi,
  smonta,
}: {
  opzioni: OpzioniConferma;
  risolvi: (si: boolean) => void;
  smonta: () => void;
}) {
  const refSi = useRef<HTMLButtonElement>(null);
  const focusPrecedente = useRef<Element | null>(null);

  useEffect(() => {
    focusPrecedente.current = document.activeElement;
    refSi.current?.focus();
    const suTasto = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        chiudi(false);
      } else if (e.key === 'Tab') {
        e.preventDefault();
        const si = refSi.current;
        if (si) si.focus();
      }
    };
    document.addEventListener('keydown', suTasto, true);
    return () => document.removeEventListener('keydown', suTasto, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function chiudi(si: boolean) {
    const prec = focusPrecedente.current;
    smonta();
    if (prec instanceof HTMLElement) prec.focus();
    risolvi(si);
  }

  return (
    <div
      className="fixed inset-0 z-[9999] flex items-center justify-center bg-indigo-950/60 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="v6-chat-conferma-titolo"
      aria-describedby="v6-chat-conferma-testo"
      onClick={(e) => {
        if (e.target === e.currentTarget) chiudi(false);
      }}
    >
      <div className="w-full max-w-md rounded-2xl border-t-2 border-amber-400 bg-white p-6 shadow-2xl">
        <h2 id="v6-chat-conferma-titolo" className="mb-2 text-lg font-semibold text-indigo-950">
          {opzioni.titolo}
        </h2>
        <p id="v6-chat-conferma-testo" className="mb-5 text-sm leading-relaxed text-indigo-900/70">
          {opzioni.testo}
        </p>
        <div className="flex justify-end gap-2">
          <button
            type="button"
            className="rounded-xl border border-indigo-950/10 bg-white px-4 py-2 text-sm font-semibold text-indigo-950 transition hover:bg-indigo-50"
            onClick={() => chiudi(false)}
          >
            Annulla
          </button>
          <button
            type="button"
            ref={refSi}
            className={`rounded-xl px-4 py-2 text-sm font-semibold text-white transition hover:brightness-110 ${
              opzioni.pericoloso ? 'bg-red-700' : 'bg-indigo-700'
            }`}
            onClick={() => chiudi(true)}
          >
            {opzioni.conferma || 'Conferma'}
          </button>
        </div>
      </div>
    </div>
  );
}

/* Finestra di conferma di marca: sostituisce window.confirm nativo in V6 Chat
 * con la stessa esperienza delle pagine servite dall'API (focus, Escape,
 * azione pericolosa evidenziata). */
export function conferma(opzioni: OpzioniConferma): Promise<boolean> {
  return new Promise((risolvi) => {
    const contenitore = document.createElement('div');
    document.body.appendChild(contenitore);
    const radice = createRoot(contenitore);
    const smonta = () => {
      radice.unmount();
      contenitore.remove();
    };
    radice.render(<PannelloConferma opzioni={opzioni} risolvi={risolvi} smonta={smonta} />);
  });
}
