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

interface Assegno {
  [nome: string]: 'mia' | 'loro';
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function pretty(nome: string): string {
  return nome.replace(/[_-]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
}

/* Wizard "Documenti" dal tavolo: scegli il PDF della libreria, decidi chi
 * compila cosa (tutto l'agente, poi firma finale a ritroso; oppure ogni
 * azienda la sua parte), scegli il firmatario e invia: il link di firma
 * finisce nella chat del tavolo e le email partono dal server. */
export default function DocumentiDialog({ session, roomId, nomeChat, onChiudi, onInviato }: Props) {
  const [fase, setFase] = useState<'file' | 'prepara' | 'invio' | 'fatto'>('file');
  const [fileNome, setFileNome] = useState('');
  const [bytes, setBytes] = useState<ArrayBuffer | null>(null);
  const [campi, setCampi] = useState<CampoPdf[]>([]);
  const [valori, setValori] = useState<Record<string, string>>({});
  const [assegno, setAssegno] = useState<Assegno>({});
  const [tuttoIo, setTuttoIo] = useState(true);
  const [email, setEmail] = useState('');
  const [giorni, setGiorni] = useState(5);
  const [nota, setNota] = useState('');
  const [errore, setErrore] = useState<string | null>(null);
  const [occupato, setOccupato] = useState(false);
  const [esito, setEsito] = useState<{ linkControparte?: string; linkMio?: string } | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);

  const compilabili = campi.filter((c) => c.tipo !== 'firma');
  const firme = campi.filter((c) => c.tipo === 'firma');

  async function scegliFile(file: File) {
    setErrore(null);
    setOccupato(true);
    try {
      const dati = await file.arrayBuffer();
      const trovati = await estraiCampiPdf(dati);
      if (!firmeTrovate(trovati)) {
        setErrore('Questo PDF non ha campi firma (AcroForm): per la firma da chat usa un modulo compilabile V6.');
        setOccupato(false);
        return;
      }
      const primoAssegno: Assegno = {};
      let giro = 0;
      for (const c of trovati) {
        if (c.tipo === 'firma') {
          primoAssegno[c.nome] = giro === 0 ? 'loro' : 'mia';
          giro += 1;
        } else {
          primoAssegno[c.nome] = 'mia';
        }
      }
      setBytes(dati);
      setFileNome(file.name);
      setCampi(trovati);
      setAssegno(primoAssegno);
      setFase('prepara');
    } catch (err) {
      setErrore(err instanceof Error ? err.message : 'Non riesco a leggere il PDF');
    } finally {
      setOccupato(false);
    }
  }

  function firmeTrovate(trovati: CampoPdf[]): boolean {
    return trovati.some((c) => c.tipo === 'firma');
  }

  function assegna(nome: string, parte: 'mia' | 'loro') {
    setAssegno((prev) => ({ ...prev, [nome]: parte }));
  }

  async function invia() {
    if (!bytes) return;
    setErrore(null);
    if (!EMAIL_RE.test(email.trim())) {
      setErrore("Inserisci l'email della controparte: è il destinatario del primo invito alla firma.");
      return;
    }
    const firmeMie = firme.filter((c) => assegno[c.nome] === 'mia').map((c) => c.nome);
    const firmeLoro = firme.filter((c) => assegno[c.nome] === 'loro').map((c) => c.nome);
    if (!firmeMie.length || !firmeLoro.length) {
      setErrore('Assegna almeno un campo firma a te e uno alla controparte.');
      return;
    }
    setOccupato(true);
    try {
      let pdfFinale: Uint8Array = new Uint8Array(bytes);
      let campiMiei = firmeMie;
      const campiLoro = firmeLoro;
      if (tuttoIo) {
        const daScrivere: Record<string, string> = {};
        for (const c of compilabili) {
          const v = (valori[c.nome] || '').trim();
          if (v) daScrivere[c.nome] = v;
        }
        pdfFinale = await compilaPdf(bytes, daScrivere);
      } else {
        campiMiei = compilabili.filter((c) => assegno[c.nome] === 'mia').map((c) => c.nome).concat(firmeMie);
        campiLoro.push(
          ...compilabili.filter((c) => assegno[c.nome] === 'loro').map((c) => c.nome),
        );
      }
      const res = await inviaDocumentoFirma(session.accessToken, roomId, {
        modalita: tuttoIo ? 'tutto_io' : 'per_parti',
        nome: fileNome,
        pdfBase64: bytesInBase64(pdfFinale),
        emailControparte: email.trim(),
        campiMiei,
        campiLoro,
        giorni,
        note: nota.trim(),
      });
      if (!res.ok || !res.linkControparte) {
        setErrore(res.error || 'Invio non riuscito: riprova tra poco.');
        return;
      }
      setEsito(res);
      setFase('fatto');
      const scadenza = res.scadenza ? new Date(res.scadenza).toLocaleDateString('it-IT') : '';
      onInviato(
        `📄 Documento inviato alla firma: ${fileNome}\n` +
          `✍️ Firma di ${email.trim()}: ${res.linkControparte}\n` +
          (scadenza ? `⏳ Scade il ${scadenza} — la firma finale torna a chi l'ha inviato (firmatario 2 di 2).` : 'La firma finale torna a chi l\u2019ha inviato (firmatario 2 di 2).'),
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
              Scegli il PDF della libreria da mandare in firma: il link finisce in questa chat e le email partono
              dal server (invito V6 Sign, certificato con catena di hash incluso).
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
                  <span className="font-medium">Compilo tutto io, firmo per ultimo</span>
                  <span className="mt-0.5 block text-xs text-brand-muted">
                    Compili tutti i campi ora; la controparte firma per prima e il documento ti ritorna per la tua firma finale.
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
                          value={assegno[c.nome] || 'mia'}
                          onChange={(e) => assegna(c.nome, e.target.value as 'mia' | 'loro')}
                        >
                          <option value="mia">La compilo io</option>
                          <option value="loro">La compila la controparte</option>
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
                      value={assegno[c.nome] || 'loro'}
                      onChange={(e) => assegna(c.nome, e.target.value as 'mia' | 'loro')}
                    >
                      <option value="loro">Firma della controparte</option>
                      <option value="mia">Firma mia (finale)</option>
                    </select>
                  </div>
                ))}
              </div>
            </div>

            <div>
              <label htmlFor="doc-email" className="mb-1 block text-[11px] font-medium text-brand-muted">
                Email della controparte (primo invito alla firma)
              </label>
              <input
                id="doc-email"
                type="email"
                className="input-field text-sm"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="nome@azienda.it"
              />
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
                  Nota per la controparte (facoltativa)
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
              ✅ Documento inviato alla firma. Il link è in chat e le email sono partite.
            </p>
            <div className="rounded-xl border border-brand-border p-3 text-xs">
              <p className="font-medium text-brand-text">Il tuo invito (firma finale, firmatario 2 di 2)</p>
              <p className="mt-1 text-brand-muted">
                Aprilo solo dopo che la controparte ha firmato: lo hai anche nella tua email.
              </p>
              <a className="mt-1 block break-all text-violet-700 underline" href={esito.linkMio} target="_blank" rel="noreferrer">
                {esito.linkMio}
              </a>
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
