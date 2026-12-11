'use client';

import { useRef, useState } from 'react';
import { inviaDocumentoFirma } from '@/lib/chat/ruoli';
import { bytesInBase64, compilaPdf, estraiCampiPdf, type CampoPdf } from '@/lib/chat/documenti';
import type { Session } from '@/lib/chat/matrix';

interface Props {
  session: Session;
  roomId: string;
  nomeChat?: string;
  onChiudi: () => void;
  onInviato: (messaggio: string) => void;
}

interface ParteFirma {
  email: string;
  io: boolean;
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MAX_PARTI = 20;

function pretty(nome: string): string {
  return nome.replace(/[_-]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
}

function etichetta(parti: ParteFirma[], i: number): string {
  return `Parte ${i + 1}${parti[i]?.io ? ' (io)' : ''}`;
}

/* Wizard "Documenti" dal tavolo: scegli il PDF della libreria, decidi chi
 * compila cosa (tutto l'agente, oppure ogni azienda la sua parte) e ordina
 * le parti alla firma (da 2 a 20): la posizione nell'elenco e' l'ordine di
 * firma, ogni parte riceve il suo invito V6 Sign e firma solo dopo le
 * precedenti (gate d'ordine lato server). */
export default function DocumentiDialog({ session, roomId, nomeChat, onChiudi, onInviato }: Props) {
  const [fase, setFase] = useState<'file' | 'prepara' | 'fatto'>('file');
  const [fileNome, setFileNome] = useState('');
  const [bytes, setBytes] = useState<ArrayBuffer | null>(null);
  const [campi, setCampi] = useState<CampoPdf[]>([]);
  const [valori, setValori] = useState<Record<string, string>>({});
  const [assegno, setAssegno] = useState<Record<string, number>>({});
  const [parti, setParti] = useState<ParteFirma[]>([
    { email: '', io: false },
    { email: '', io: true },
  ]);
  const [tuttoIo, setTuttoIo] = useState(true);
  const [giorni, setGiorni] = useState(5);
  const [nota, setNota] = useState('');
  const [errore, setErrore] = useState<string | null>(null);
  const [occupato, setOccupato] = useState(false);
  const [esito, setEsito] = useState<{ totale?: number; link?: Array<{ email: string; seq: number; link: string }> } | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);

  const compilabili = campi.filter((c) => c.tipo !== 'firma');
  const firme = campi.filter((c) => c.tipo === 'firma');

  async function scegliFile(file: File) {
    setErrore(null);
    setOccupato(true);
    try {
      const dati = await file.arrayBuffer();
      const trovati = await estraiCampiPdf(dati);
      if (!trovati.some((c) => c.tipo === 'firma')) {
        setErrore('Questo PDF non ha campi firma (AcroForm): per la firma da chat usa un modulo compilabile V6.');
        setOccupato(false);
        return;
      }
      const n = parti.length;
      const primo: Record<string, number> = {};
      let giro = 0;
      for (const c of trovati) {
        if (c.tipo === 'firma') {
          primo[c.nome] = giro % n;
          giro += 1;
        } else {
          primo[c.nome] = 0;
        }
      }
      setBytes(dati);
      setFileNome(file.name);
      setCampi(trovati);
      setAssegno(primo);
      setFase('prepara');
    } catch (err) {
      setErrore(err instanceof Error ? err.message : 'Non riesco a leggere il PDF');
    } finally {
      setOccupato(false);
    }
  }

  function cambioParti(prossime: ParteFirma[]) {
    setParti(prossime);
    const n = prossime.length;
    setAssegno((prev) => {
      const rivisto: Record<string, number> = {};
      let giro = 0;
      for (const c of campi) {
        if (c.tipo === 'firma') {
          rivisto[c.nome] = giro % n;
          giro += 1;
        } else {
          rivisto[c.nome] = Math.min(prev[c.nome] ?? 0, n - 1);
        }
      }
      return rivisto;
    });
  }

  function aggiungiParte() {
    if (parti.length >= MAX_PARTI) return;
    cambioParti([...parti, { email: '', io: false }]);
  }

  function rimuoviParte(i: number) {
    if (parti.length <= 2) return;
    cambioParti(parti.filter((_, k) => k !== i));
  }

  async function invia() {
    if (!bytes) return;
    setErrore(null);
    if (parti.some((p) => !p.io && !EMAIL_RE.test(p.email.trim()))) {
      setErrore("Controlla le email delle parti: quelle esterne devono essere valide (la parte con 'Sono io' la prende dal tuo registro in Organizzazione).");
      return;
    }
    const esterne = parti.filter((p) => !p.io).map((p) => p.email.trim().toLowerCase());
    if (new Set(esterne).size !== esterne.length) {
      setErrore('Email doppie tra le parti: ogni parte deve avere la sua email.');
      return;
    }
    const campiParte: string[][] = parti.map((_, i) =>
      tuttoIo
        ? firme.filter((c) => assegno[c.nome] === i).map((c) => c.nome)
        : campi.filter((c) => assegno[c.nome] === i).map((c) => c.nome),
    );
    const vuota = campiParte.findIndex((lista) => !lista.length);
    if (vuota >= 0) {
      setErrore(
        tuttoIo
          ? `La parte ${vuota + 1} non ha una firma assegnata: dalle almeno un campo firma.`
          : `La parte ${vuota + 1} non ha campi assegnati: dalle almeno un campo da compilare o una firma.`,
      );
      return;
    }
    setOccupato(true);
    try {
      let pdfFinale: Uint8Array = new Uint8Array(bytes);
      if (tuttoIo) {
        const daScrivere: Record<string, string> = {};
        for (const c of compilabili) {
          const v = (valori[c.nome] || '').trim();
          if (v) daScrivere[c.nome] = v;
        }
        pdfFinale = await compilaPdf(bytes, daScrivere);
      }
      const res = await inviaDocumentoFirma(session.accessToken, roomId, {
        modalita: tuttoIo ? 'tutto_io' : 'per_parti',
        nome: fileNome,
        pdfBase64: bytesInBase64(pdfFinale),
        parti: parti.map((p, i) => ({
          ...(p.io ? { io: true } : { email: p.email.trim().toLowerCase() }),
          campi: campiParte[i],
        })),
        giorni,
        note: nota.trim(),
      });
      if (!res.ok || !res.link?.length) {
        setErrore(res.error || 'Invio non riuscito: riprova tra poco.');
        return;
      }
      setEsito(res);
      setFase('fatto');
      const scadenza = res.scadenza ? new Date(res.scadenza).toLocaleDateString('it-IT') : '';
      const prima = res.link[0];
      const ordine = res.link.map((l) => l.email).join(' → ');
      onInviato(
        `📄 Documento inviato alla firma: ${fileNome} (${res.totale ?? res.link.length} parti)\n` +
          `✍️ Firma 1 di ${res.totale ?? res.link.length} — ${prima.email}: ${prima.link}\n` +
          `⏳ Ordine di firma: ${ordine}` +
          (scadenza ? ` — scade il ${scadenza}.` : '.'),
      );
    } catch (err) {
      setErrore(err instanceof Error ? err.message : 'Invio non riuscito');
    } finally {
      setOccupato(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 p-0 sm:items-center sm:p-6" onClick={onChiudi}>
      <div
        className="card-surface max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-b-none p-6 sm:rounded-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <h2 className="text-lg font-bold text-violet-900">Documenti del tavolo</h2>
        {nomeChat && <p className="mt-0.5 text-xs text-brand-muted">{nomeChat}</p>}

        {fase === 'file' && (
          <div className="mt-4">
            <p className="text-sm leading-snug text-brand-muted">
              Scegli il PDF della libreria da mandare in firma: i link finiscono in questa chat e le email partono
              dal server (invito V6 Sign per parte, certificato con catena di hash incluso).
            </p>
            <input
              ref={fileRef}
              type="file"
              accept="application/pdf,.pdf"
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) void scegliFile(f);
                if (fileRef.current) fileRef.current.value = '';
              }}
            />
            <button type="button" className="btn-primary mt-3 w-full text-sm" disabled={occupato} onClick={() => fileRef.current?.click()}>
              {occupato ? 'Leggo il PDF…' : '📄 Scegli il PDF'}
            </button>
          </div>
        )}

        {fase === 'prepara' && (
          <div className="mt-4 space-y-4">
            <div className="rounded-xl border border-brand-border p-3 text-sm">
              <div className="font-medium text-brand-text">{fileNome}</div>
              <div className="text-xs text-brand-muted">
                {compilabili.length} campi da compilare · {firme.length} campi firma
              </div>
            </div>

            <div>
              <p className="mb-1 block text-[11px] font-medium text-brand-muted">Chi compila i campi</p>
              <div className="grid gap-2">
                <button
                  type="button"
                  onClick={() => setTuttoIo(true)}
                  className={`rounded-xl border p-3 text-left text-sm ${tuttoIo ? 'border-violet-500 bg-violet-50' : 'border-brand-border'}`}
                >
                  <span className="font-medium">Compilo tutto io</span>
                  <span className="mt-0.5 block text-xs text-brand-muted">
                    Compili tutti i campi ora; poi ogni parte firma la sua firma nell&apos;ordine scelto.
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => setTuttoIo(false)}
                  className={`rounded-xl border p-3 text-left text-sm ${!tuttoIo ? 'border-violet-500 bg-violet-50' : 'border-brand-border'}`}
                >
                  <span className="font-medium">Ogni azienda la sua parte</span>
                  <span className="mt-0.5 block text-xs text-brand-muted">
                    Assegni i campi: ognuno compila la sua parte e firma la sua firma nel suo invito.
                  </span>
                </button>
              </div>
            </div>

            <div>
              <p className="mb-1 block text-[11px] font-medium text-brand-muted">Le parti, in ordine di firma</p>
              <div className="space-y-2 rounded-xl border border-brand-border p-3">
                {parti.map((p, i) => (
                  <div key={i} className="flex items-center gap-2">
                    <span className="w-16 shrink-0 text-xs font-medium text-brand-text">Parte {i + 1}</span>
                    <input
                      type="email"
                      className="input-field flex-1 py-1 text-xs"
                      placeholder="nome@azienda.it"
                      value={p.io ? '' : p.email}
                      disabled={p.io}
                      onChange={(e) => setParti((prev) => prev.map((q, k) => (k === i ? { ...q, email: e.target.value } : q)))}
                    />
                    <label className="flex shrink-0 items-center gap-1 text-xs text-brand-muted">
                      <input
                        type="checkbox"
                        checked={p.io}
                        onChange={(e) => setParti((prev) => prev.map((q, k) => (k === i ? { ...q, io: e.target.checked } : q)))}
                      />
                      Sono io
                    </label>
                    {parti.length > 2 && (
                      <button
                        type="button"
                        className="shrink-0 px-1 text-brand-muted hover:text-red-600"
                        aria-label={`Rimuovi la parte ${i + 1}`}
                        onClick={() => rimuoviParte(i)}
                      >
                        ✕
                      </button>
                    )}
                  </div>
                ))}
                {parti.length < MAX_PARTI && (
                  <button type="button" className="text-xs text-violet-700 underline" onClick={aggiungiParte}>
                    + Aggiungi parte
                  </button>
                )}
              </div>
            </div>

            {compilabili.length > 0 && (
              <div>
                <p className="mb-1 block text-[11px] font-medium text-brand-muted">
                  {tuttoIo ? 'Compila i campi del documento' : 'Assegna i campi alle parti'}
                </p>
                <div className="max-h-56 space-y-2 overflow-y-auto rounded-xl border border-brand-border p-3">
                  {compilabili.map((c) => (
                    <div key={c.nome} className="flex items-center gap-2">
                      <span className="w-36 shrink-0 truncate text-xs text-brand-text" title={c.nome}>
                        {pretty(c.nome)}
                      </span>
                      {tuttoIo ? (
                        c.tipo === 'scelta' ? (
                          <select
                            className="input-field flex-1 py-1 text-xs"
                            value={valori[c.nome] || ''}
                            onChange={(e) => setValori((prev) => ({ ...prev, [c.nome]: e.target.value }))}
                          >
                            <option value="">— scegli —</option>
                            {(c.opzioni || []).map((o) => (
                              <option key={o} value={o}>
                                {o}
                              </option>
                            ))}
                          </select>
                        ) : c.tipo === 'si_no' ? (
                          <select
                            className="input-field flex-1 py-1 text-xs"
                            value={valori[c.nome] || ''}
                            onChange={(e) => setValori((prev) => ({ ...prev, [c.nome]: e.target.value }))}
                          >
                            <option value="">—</option>
                            <option value="Si">Sì</option>
                            <option value="No">No</option>
                          </select>
                        ) : (
                          <input
                            type="text"
                            className="input-field flex-1 py-1 text-xs"
                            value={valori[c.nome] || ''}
                            onChange={(e) => setValori((prev) => ({ ...prev, [c.nome]: e.target.value }))}
                          />
                        )
                      ) : (
                        <select
                          className="input-field flex-1 py-1 text-xs"
                          value={assegno[c.nome] ?? 0}
                          onChange={(e) => setAssegno((prev) => ({ ...prev, [c.nome]: Number(e.target.value) }))}
                        >
                          {parti.map((_, i) => (
                            <option key={i} value={i}>
                              La compila {etichetta(parti, i)}
                            </option>
                          ))}
                        </select>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            )}

            <div>
              <p className="mb-1 block text-[11px] font-medium text-brand-muted">Campi firma</p>
              <div className="space-y-2 rounded-xl border border-brand-border p-3">
                {firme.map((c) => (
                  <div key={c.nome} className="flex items-center gap-2">
                    <span className="w-36 shrink-0 truncate text-xs text-brand-text" title={c.nome}>
                      ✍️ {pretty(c.nome)}
                    </span>
                    <select
                      className="input-field flex-1 py-1 text-xs"
                      value={assegno[c.nome] ?? 0}
                      onChange={(e) => setAssegno((prev) => ({ ...prev, [c.nome]: Number(e.target.value) }))}
                    >
                      {parti.map((_, i) => (
                        <option key={i} value={i}>
                          Firma di {etichetta(parti, i)}
                        </option>
                      ))}
                    </select>
                  </div>
                ))}
              </div>
            </div>

            <div className="flex items-end gap-2">
              <div className="w-28">
                <label htmlFor="doc-giorni" className="mb-1 block text-[11px] font-medium text-brand-muted">
                  Scadenza (giorni)
                </label>
                <input
                  id="doc-giorni"
                  type="number"
                  min={1}
                  max={30}
                  className="input-field py-1 text-sm"
                  value={giorni}
                  onChange={(e) => setGiorni(Math.max(1, Math.min(30, Number(e.target.value) || 5)))}
                />
              </div>
              <div className="flex-1">
                <label htmlFor="doc-nota" className="mb-1 block text-[11px] font-medium text-brand-muted">
                  Nota per le parti (facoltativa)
                </label>
                <input
                  id="doc-nota"
                  type="text"
                  className="input-field py-1 text-sm"
                  value={nota}
                  maxLength={200}
                  onChange={(e) => setNota(e.target.value)}
                />
              </div>
            </div>
          </div>
        )}

        {fase === 'fatto' && esito && (
          <div className="mt-4 space-y-3">
            <p className="rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-700">
              ✅ Documento inviato alla firma: {esito.totale ?? esito.link?.length ?? 0} parti, email partite.
            </p>
            <div className="rounded-xl border border-brand-border p-3 text-xs">
              <p className="font-medium text-brand-text">I link, in ordine di firma</p>
              <p className="mt-1 text-brand-muted">
                Aprilo solo quando tocca a te: ogni firma sblocca la successiva. Li hai anche via email.
              </p>
              <div className="mt-2 space-y-2">
                {(esito.link || []).map((l) => (
                  <div key={l.seq}>
                    <p className="text-brand-text">
                      Firmatario {l.seq} di {esito.totale} — {l.email}
                    </p>
                    <a className="block break-all text-violet-700 underline" href={l.link} target="_blank" rel="noreferrer">
                      {l.link}
                    </a>
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}

        {errore && <p className="mt-3 text-sm text-red-600">{errore}</p>}

        <div className="mt-5 flex justify-end gap-2">
          <button type="button" className="btn-ghost" onClick={onChiudi}>
            {fase === 'fatto' ? 'Chiudi' : 'Annulla'}
          </button>
          {fase === 'prepara' && (
            <button type="button" className="btn-primary" disabled={occupato} onClick={() => void invia()}>
              {occupato ? 'Invio…' : '✉️ Invia alla firma'}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
