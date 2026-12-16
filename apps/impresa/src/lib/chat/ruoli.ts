/* Ruoli V6 Chat (chat agenti) e account esterni.
 *
 * I ruoli vivono sul server V6 in un registro su Synapse (eventi di stato
 * it.v6.chat.ruolo letti dal bot): la PWA presenta il token di sessione
 * Matrix e il server chiede all'homeserver chi lo possiede (whoami) — il
 * client non dichiara mai il proprio ruolo. Gerarchia:
 *   superadmin > admin (reparto) > chief > agente   (+ esterno: controparte)
 * Fail-open: se il server non risponde tutti restano agenti semplici
 * (niente creazione tavoli, tutto il resto funziona).
 */

export type Ruolo = 'superadmin' | 'admin' | 'chief' | 'agente' | 'esterno';

export interface Contatto {
  utente: string;
  ruolo: Ruolo;
  reparto?: string;
  azienda?: string;
}

/* Statistiche organizzazione (solo per chi gestisce i ruoli): per ogni
 * amministratore e chief, quanti tavoli ha e quante chat contengono. */
export interface UtenteOrganizzazione {
  utente: string;
  ruolo: Ruolo;
  reparto?: string;
  azienda?: string;
  tavoli: number | null;
  chat: number | null;
}

export interface Organizzazione {
  utenti: UtenteOrganizzazione[];
}

export interface ChiSono {
  utente: string;
  ruolo: Ruolo;
  reparto?: string;
  puoCreareTavolo: boolean;
  puoCreareEsterni: boolean;
  puoGestireRuoli?: boolean;
  contatti?: Contatto[];
  organizzazione?: Organizzazione | null;
  /* AI dei reparti (solo superadmin): provider scelto in app per ogni reparto;
   * aiBase e' il provider delle env del server. Mai le chiavi. */
  aiBase?: string | null;
  ai?: AiReparto[];
  /* Identità del bot V6 (debrief e annunci di call): l'app lo invita in ogni
   * nuova chat perché possa leggere il transcript e scrivere i riassunti. */
  bot?: string;
  /* Canale aziendale "Comunicazioni" (Lotto E): i chief e chi gestisce i ruoli
   * scrivono, tutti gli altri lo leggono. E' l'id della room dedicata. */
  comunicazioni?: string;
}

export function chatApiBase(): string {
  return process.env.NEXT_PUBLIC_V6CHAT_API || 'https://v6-document-api.onrender.com/api';
}

export type ProviderAi = 'groq' | 'mistral';

export interface AiReparto {
  reparto: string;
  provider: ProviderAi;
  model: string;
  conChiave: boolean;
}

/* Salva (o rimuove, con provider '') la config AI di un reparto: solo
 * superadmin, la chiave puo' restare vuota per usare quella del server. */
export async function salvaAiReparto(
  matrixToken: string,
  dati: { reparto: string; provider: string; key: string; model?: string },
): Promise<{ ok: boolean; error?: string }> {
  try {
    const res = await fetch(`${chatApiBase()}/chat/ai`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: matrixToken, ...dati }),
    });
    const data = await res.json().catch(() => ({}));
    if (res.ok && data && data.ok) return { ok: true };
    return { ok: false, error: (data && data.error) || `Errore ${res.status}` };
  } catch {
    return { ok: false, error: 'Server non raggiungibile: riprova tra poco.' };
  }
}

/* Una call programmata del calendario V6 (registro su Synapse, con ID). */
export interface CallV6 {
  callId: string;
  roomId: string;
  titolo: string;
  inizio: number;
  fine: number;
  partecipanti: string[];
  note: string;
  da: string;
  stato: string;
  promemoria: boolean;
}

/* Il calendario V6 in-app: le call che riguardano l'utente (il superadmin
 * vede tutte). Affianca il calendario personale (link Google per call). */
export async function listaCallV6(matrixToken: string): Promise<{ ok: boolean; call?: CallV6[]; error?: string }> {
  try {
    const res = await fetch(`${chatApiBase()}/chat/calendario`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: matrixToken }),
    });
    const data = await res.json().catch(() => ({}));
    if (res.ok && data && data.ok) return { ok: true, call: Array.isArray(data.call) ? data.call : [] };
    return { ok: false, error: (data && data.error) || `Errore ${res.status}` };
  } catch {
    return { ok: false, error: 'Server non raggiungibile: riprova tra poco.' };
  }
}

export async function chiSono(matrixToken: string): Promise<ChiSono | null> {
  try {
    const res = await fetch(`${chatApiBase()}/chat/utente`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: matrixToken }),
    });
    if (!res.ok) return null;
    const data = await res.json();
    if (!data || !data.ok) return null;
    return {
      utente: data.utente,
      ruolo: data.ruolo,
      reparto: data.reparto || undefined,
      puoCreareTavolo: !!data.puoCreareTavolo,
      puoCreareEsterni: !!data.puoCreareEsterni,
      puoGestireRuoli: !!data.puoGestireRuoli,
      contatti: Array.isArray(data.contatti) ? data.contatti : undefined,
      organizzazione: data.organizzazione || null,
      bot: data.bot || undefined,
      comunicazioni: typeof data.comunicazioni === 'string' ? data.comunicazioni : undefined,
      aiBase: typeof data.aiBase === 'string' ? data.aiBase : undefined,
      ai: Array.isArray(data.ai) ? data.ai : undefined,
    };
  } catch {
    return null;
  }
}

export interface EsternoCreato {
  ok: boolean;
  utente?: string;
  error?: string;
}

/* Crea l'account della controparte esterna (tavolo bianco): serve per
 * invitarla, dato che la registrazione pubblica dell'homeserver è chiusa. */
export async function creaUtenteEsterno(
  matrixToken: string,
  nome: string,
  password: string,
): Promise<EsternoCreato> {
  try {
    const res = await fetch(`${chatApiBase()}/chat/utente/crea`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: matrixToken, nome, password }),
    });
    const data = await res.json().catch(() => ({}));
    if (res.ok && data && data.ok) return { ok: true, utente: data.utente };
    return { ok: false, error: (data && data.error) || `Errore ${res.status}` };
  } catch {
    return { ok: false, error: 'Server non raggiungibile: riprova tra poco.' };
  }
}

export interface DebriefEsito {
  ok: boolean;
  versione?: number;
  aggiornamento?: boolean;
  motivo?: string;
  error?: string;
}

/* Prepara il debrief della chat: il bot legge il transcript e, se l'AI è
 * configurata sul server, pubblica il riassunto (o la versione aggiornata).
 * Con motivo 'ai_non_configurata' l'agente lo scrive a mano dal client. */
export async function preparaDebrief(matrixToken: string, roomId: string): Promise<DebriefEsito> {
  try {
    const res = await fetch(`${chatApiBase()}/chat/debrief`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: matrixToken, roomId }),
    });
    const data = await res.json().catch(() => ({}));
    if (res.ok && data && data.ok) {
      return { ok: true, versione: data.versione, aggiornamento: !!data.aggiornamento };
    }
    return { ok: false, motivo: (data && data.motivo) || undefined, error: (data && data.error) || `Errore ${res.status}` };
  } catch {
    return { ok: false, error: 'Server non raggiungibile: riprova tra poco.' };
  }
}

/* Il bot annuncia in chat l'avvio o la fine di una call: la fine è uno dei
 * gate che portano al debrief. */
export async function segnalaCall(
  matrixToken: string,
  roomId: string,
  azione: 'avviata' | 'terminata',
  link?: string,
): Promise<{ ok: boolean; error?: string }> {
  try {
    const res = await fetch(`${chatApiBase()}/chat/call`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: matrixToken, roomId, azione, link }),
    });
    const data = await res.json().catch(() => ({}));
    if (res.ok && data && data.ok) return { ok: true };
    return { ok: false, error: (data && data.error) || `Errore ${res.status}` };
  } catch {
    return { ok: false, error: 'Server non raggiungibile: riprova tra poco.' };
  }
}

/* Programma una call: il bot la annuncia in chat, la registra nel registro
 * (da cui parte il promemoria del debrief mezz'ora dopo la fine) e l'agente
 * la salva nel calendario con il link templato (Meet incluso). */
export async function programmaCall(
  matrixToken: string,
  roomId: string,
  dati: { titolo: string; inizio: number; fine: number; partecipanti?: string[]; note?: string },
): Promise<{ ok: boolean; error?: string }> {
  try {
    const res = await fetch(`${chatApiBase()}/chat/call`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: matrixToken, roomId, azione: 'programmata', ...dati }),
    });
    const data = await res.json().catch(() => ({}));
    if (res.ok && data && data.ok) return { ok: true };
    return { ok: false, error: (data && data.error) || `Errore ${res.status}` };
  } catch {
    return { ok: false, error: 'Server non raggiungibile: riprova tra poco.' };
  }
}

/* Link templato di Google Calendar: apre la app Calendario con titolo, orari,
 * invitati e la richiesta di generare la conference Meet (conferenceData). */
export function linkCalendario(dati: {
  titolo: string;
  inizio: number;
  fine: number;
  note?: string;
  emails?: string[];
}): string {
  const p = (n: number) => String(n).padStart(2, '0');
  const fmt = (ms: number) => {
    const d = new Date(ms);
    return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}T${p(d.getHours())}${p(d.getMinutes())}00`;
  };
  const q = new URLSearchParams();
  q.set('action', 'TEMPLATE');
  q.set('text', dati.titolo);
  q.set('dates', `${fmt(dati.inizio)}/${fmt(dati.fine)}`);
  if (dati.note) q.set('details', dati.note);
  if (dati.emails && dati.emails.length) q.set('add', dati.emails.join(','));
  q.set('conferenceData', '1');
  return `https://calendar.google.com/calendar/render?${q.toString()}`;
}

/* Scarica il debrief compilabile in PDF (AcroForm, via senza AI): blob -> download. */
export async function scaricaDebriefPdf(matrixToken: string, roomId: string): Promise<{ ok: boolean; error?: string }> {
  try {
    const res = await fetch(`${chatApiBase()}/chat/debrief/pdf`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: matrixToken, roomId }),
    });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      return { ok: false, error: (data && data.error) || `Errore ${res.status}` };
    }
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `debrief-${new Date().toISOString().slice(0, 10)}.pdf`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 5000);
    return { ok: true };
  } catch {
    return { ok: false, error: 'Server non raggiungibile: riprova tra poco.' };
  }
}

export interface AssegnaRuoloEsito {
  ok: boolean;
  error?: string;
}

export interface AgenteCreato {
  ok: boolean;
  utente?: string;
  password?: string;
  emailInviata?: boolean;
  error?: string;
}

/* Crea un utente interno (agente/chief/amministrazione) dal pannello
 * Organizzazione: il server crea l'account, scrive il ruolo nel registro e,
 * se c'e' l'email, invia le credenziali subito al nuovo utente. */
export async function creaAgente(
  matrixToken: string,
  dati: { nome: string; password?: string; email?: string; ruolo: Ruolo; reparto?: string; azienda?: string },
): Promise<AgenteCreato> {
  try {
    const res = await fetch(`${chatApiBase()}/chat/agente/crea`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: matrixToken, ...dati }),
    });
    const data = await res.json().catch(() => ({}));
    if (res.ok && data && data.ok) {
      return { ok: true, utente: data.utente, password: data.password, emailInviata: !!data.emailInviata };
    }
    return { ok: false, error: (data && data.error) || `Errore ${res.status}` };
  } catch {
    return { ok: false, error: 'Server non raggiungibile: riprova tra poco.' };
  }
}

/* Assegna un ruolo dall'app: il server valida la matrice (superadmin tutto
 * ovunque, amministratore solo nel proprio reparto) e scrive nel registro
 * su Synapse, che è la fonte autorevole. */
export async function assegnaRuolo(
  matrixToken: string,
  utente: string,
  ruolo: Ruolo,
  reparto = '',
  azienda?: string,
): Promise<AssegnaRuoloEsito> {
  try {
    const res = await fetch(`${chatApiBase()}/chat/ruolo`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: matrixToken, utente, ruolo, reparto, azienda }),
    });
    const data = await res.json().catch(() => ({}));
    if (res.ok && data && data.ok) return { ok: true };
    return { ok: false, error: (data && data.error) || `Errore ${res.status}` };
  } catch {
    return { ok: false, error: 'Server non raggiungibile: riprova tra poco.' };
  }
}

/* Messaggio programmato: il server lo conserva nel registro e lo sweeper lo
 * invia in chat quando arriva l'ora (precisione a minuti, come i promemoria). */
export async function programmaMessaggio(
  matrixToken: string,
  roomId: string,
  dati: { testo: string; inviaAlle: number },
): Promise<{ ok: boolean; error?: string }> {
  try {
    const res = await fetch(`${chatApiBase()}/chat/messaggio/programmato`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: matrixToken, roomId, ...dati }),
    });
    const data = await res.json().catch(() => ({}));
    if (res.ok && data && data.ok) return { ok: true };
    return { ok: false, error: (data && data.error) || `Errore ${res.status}` };
  } catch {
    return { ok: false, error: 'Server non raggiungibile: riprova tra poco.' };
  }
}

/* Voce di audit: chi ha cambiato cosa e quando (ruoli e config AI). */
export interface VoceAudit {
  tipo: 'ruolo' | 'ai' | 'export' | 'dispositivo' | 'scadenza';
  utente: string;
  dettaglio: string;
  reparto?: string;
  da: string;
  ts: number;
}

/* Registro modifiche (audit log): superadmin e amministrazione vedono i
 * cambi di ruolo (e il superadmin anche le config AI) letti dal registro. */
export async function leggiAudit(matrixToken: string): Promise<{ ok: boolean; voci?: VoceAudit[]; error?: string }> {
  try {
    const res = await fetch(`${chatApiBase()}/chat/audit`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: matrixToken }),
    });
    const data = await res.json().catch(() => ({}));
    if (res.ok && data && data.ok) return { ok: true, voci: Array.isArray(data.voci) ? data.voci : [] };
    return { ok: false, error: (data && data.error) || `Errore ${res.status}` };
  } catch {
    return { ok: false, error: 'Server non raggiungibile: riprova tra poco.' };
  }
}

/* KPI aziendali: per ogni persona della rete, quanto muove in V6 Chat.
 * "Debrief chiusi" = quante chat con debrief a cui partecipa: e' il segnale
 * di attivita' portata a conclusione. */
export interface KpiPersona {
  utente: string;
  ruolo: string;
  reparto: string;
  messaggi: number;
  chatAttive: number;
  debriefChiusi: number;
  tavoliCreati: number;
  ultimo: number;
  /* Esiti della fase trattativa (Lotto B): l'esito del tavolo e' accreditato
   * a chi l'ha aperto. Opzionali: il server meno recente non li manda. */
  vinte?: number;
  perse?: number;
}

export interface KpiAzienda {
  utenti: KpiPersona[];
  totali: { chat: number; debrief: number; messaggi: number; vinte?: number; perse?: number };
}

/* Classifica (superadmin tutta l'azienda, amministratore di reparto il
 * proprio reparto): il server aggrega da Synapse e filtra per ruolo. */
export async function leggiKpi(matrixToken: string): Promise<{ ok: boolean; kpi?: KpiAzienda; error?: string }> {
  try {
    const res = await fetch(`${chatApiBase()}/chat/kpi`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: matrixToken }),
    });
    const data = await res.json().catch(() => ({}));
    if (res.ok && data && data.ok && data.kpi) return { ok: true, kpi: data.kpi as KpiAzienda };
    return { ok: false, error: (data && data.error) || `Errore ${res.status}` };
  } catch {
    return { ok: false, error: 'Server non raggiungibile: riprova tra poco.' };
  }
}

/* Da debrief a V6 Sign: il server genera il PDF del debrief e apre un invito
 * di firma; ritorna il link (stesso meccanismo degli inviti email, senza email). */
export async function firmaDebriefConSign(
  matrixToken: string,
  roomId: string,
): Promise<{ ok: boolean; link?: string; error?: string }> {
  try {
    const res = await fetch(`${chatApiBase()}/chat/debrief/firma`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: matrixToken, roomId }),
    });
    const data = await res.json().catch(() => ({}));
    if (res.ok && data && data.ok && data.link) return { ok: true, link: data.link };
    return { ok: false, error: (data && data.error) || `Errore ${res.status}` };
  } catch {
    return { ok: false, error: 'Server non raggiungibile: riprova tra poco.' };
  }
}

/* Stato firma da V6 Sign per l'utente: decide il server (gate di fatturazione),
 * il client si limita a mostrarlo o nasconderlo. */
export async function statoFirmaChat(
  matrixToken: string,
): Promise<{ ok: boolean; abilitato?: boolean; azienda?: string; error?: string }> {
  try {
    const res = await fetch(`${chatApiBase()}/chat/firma/stato`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: matrixToken }),
    });
    const data = await res.json().catch(() => ({}));
    if (res.ok && data && data.ok) {
      return { ok: true, abilitato: !!data.abilitato, azienda: data.azienda || undefined };
    }
    return { ok: false, error: (data && data.error) || `Errore ${res.status}` };
  } catch {
    return { ok: false, error: 'Server non raggiungibile: riprova tra poco.' };
  }
}

/* Verifica della grafia di un'azienda contro le registrazioni V6 Sign attive:
 * il server risponde solo vero/falso col nome canonico (mai un elenco).
 * Serve come aiuto mentre si scrive l'azienda nel registro organizzazione. */
export async function verificaAziendaFirma(
  matrixToken: string,
  azienda: string,
): Promise<{ ok: boolean; match?: boolean; azienda?: string; error?: string }> {
  try {
    const res = await fetch(`${chatApiBase()}/chat/firma/azienda-verifica`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: matrixToken, azienda }),
    });
    const data = await res.json().catch(() => ({}));
    if (res.ok && data && data.ok) {
      return { ok: true, match: !!data.match, azienda: data.azienda || undefined };
    }
    return { ok: false, error: (data && data.error) || `Errore ${res.status}` };
  } catch {
    return { ok: false, error: 'Server non raggiungibile: riprova tra poco.' };
  }
}

/* Firma un allegato PDF della chat con V6 Sign: il server lo scarica da
 * Synapse col token di chi chiede (è nella room), apre l'invito e annuncia
 * il link in chat. Consuma la quota V6 Sign dell'azienda. */
export async function firmaAllegatoConSign(
  matrixToken: string,
  roomId: string,
  url: string,
  nome: string,
): Promise<{ ok: boolean; link?: string; error?: string }> {
  try {
    const res = await fetch(`${chatApiBase()}/chat/documenti/firma`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: matrixToken, roomId, url, nome }),
    });
    const data = await res.json().catch(() => ({}));
    if (res.ok && data && data.ok && data.link) return { ok: true, link: data.link };
    return { ok: false, error: (data && data.error) || `Errore ${res.status}` };
  } catch {
    return { ok: false, error: 'Server non raggiungibile: riprova tra poco.' };
  }
}

/* Menu guida: al tocco di un pulsante nella chat di benvenuto il bot
 * risponde in chat con la spiegazione dell'argomento (API, immediata). */
export async function chiediAiuto(
  matrixToken: string,
  roomId: string,
  argomento: string,
): Promise<{ ok: boolean; error?: string }> {
  try {
    const res = await fetch(`${chatApiBase()}/chat/aiuto`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: matrixToken, roomId, argomento }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.ok) return { ok: false, error: (data && data.error) || `Errore ${res.status}` };
    return { ok: true };
  } catch {
    return { ok: false, error: 'Server non raggiungibile: riprova tra poco.' };
  }
}

/* Riassunto AI "cosa mi sono perso": il bot rilegge la chat e posta il punto
 * della situazione (API, usa la config AI del registro). */
export async function richiediRiassunto(
  matrixToken: string,
  roomId: string,
): Promise<{ ok: boolean; testo?: string; error?: string }> {
  try {
    const res = await fetch(`${chatApiBase()}/chat/riassunto`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: matrixToken, roomId }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.ok) {
      const motivi: Record<string, string> = {
        pochi_messaggi: 'Troppo pochi messaggi da riassumere.',
        ai_offline: 'AI non configurata: chiedi all\'amministratore.',
        fuori_dalla_chat: 'Non fai parte di questa chat.',
      };
      return { ok: false, error: motivi[data.motivo] || data.error || `Errore ${res.status}` };
    }
    return { ok: true, testo: data.testo };
  } catch {
    return { ok: false, error: 'Server non raggiungibile: riprova tra poco.' };
  }
}

/* Calendario Google (G1): stato del collegamento dell'utente (per Impostazioni). */
export async function statoGoogle(
  matrixToken: string,
): Promise<{ ok: boolean; connesso?: boolean; email?: string; error?: string }> {
  try {
    const res = await fetch(`${chatApiBase()}/chat/google/stato`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: matrixToken }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.ok) return { ok: false, error: (data && data.error) || `Errore ${res.status}` };
    return { ok: true, connesso: !!data.connesso, email: data.email || '' };
  } catch {
    return { ok: false, error: 'Server non raggiungibile: riprova tra poco.' };
  }
}

/* Calendario Google: apre il consenso OAuth (il server ritorna l'URL da aprire). */
export async function avviaCollegamentoGoogle(
  matrixToken: string,
): Promise<{ ok: boolean; url?: string; error?: string }> {
  try {
    const res = await fetch(`${chatApiBase()}/chat/google/start`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: matrixToken }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.ok) return { ok: false, error: (data && data.error) || `Errore ${res.status}` };
    return { ok: true, url: data.url };
  } catch {
    return { ok: false, error: 'Server non raggiungibile: riprova tra poco.' };
  }
}

/* Calendario Google: disconnette l'account (audit + rimozione dal registro). */
export async function scollegaGoogleAccount(
  matrixToken: string,
): Promise<{ ok: boolean; error?: string }> {
  try {
    const res = await fetch(`${chatApiBase()}/chat/google/scollega`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: matrixToken }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.ok) return { ok: false, error: (data && data.error) || `Errore ${res.status}` };
    return { ok: true };
  } catch {
    return { ok: false, error: 'Server non raggiungibile: riprova tra poco.' };
  }
}

/* Esporta il transcript della chat in PDF (server, pdf-lib): blob -> download. */
export async function esportaChatPdf(matrixToken: string, roomId: string): Promise<{ ok: boolean; error?: string }> {
  try {
    const res = await fetch(`${chatApiBase()}/chat/export`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: matrixToken, roomId }),
    });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      return { ok: false, error: (data && data.error) || `Errore ${res.status}` };
    }
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `v6-chat-${new Date().toISOString().slice(0, 10)}.pdf`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 5000);
    return { ok: true };
  } catch {
    return { ok: false, error: 'Server non raggiungibile: riprova tra poco.' };
  }
}

/* Password dimenticata: reset self-service con il codice TOTP dell'amministrazione
 * (fornito fuori canale, es. a voce). Il server disconnette le sessioni attive. */
export async function resetPasswordChat(
  utente: string,
  password: string,
  totp: string,
): Promise<{ ok: boolean; error?: string }> {
  try {
    const res = await fetch(`${chatApiBase()}/chat/password/dimenticata`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ utente, password, totp }),
    });
    const data = await res.json().catch(() => ({}));
    if (res.ok && data && data.ok) return { ok: true };
    return { ok: false, error: (data && data.error) || `Errore ${res.status}` };
  } catch {
    return { ok: false, error: 'Server non raggiungibile: riprova tra poco.' };
  }
}

export function generaPassword(): string {
  const alfabeto = 'abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const buf = new Uint32Array(14);
  crypto.getRandomValues(buf);
  return Array.from(buf, (n) => alfabeto[n % alfabeto.length]).join('');
}

export function etichettaRuolo(ruolo: Ruolo): string {
  if (ruolo === 'superadmin') return 'Super amministratore';
  if (ruolo === 'admin') return 'Amministrazione';
  if (ruolo === 'chief') return 'Chief agent';
  if (ruolo === 'esterno') return 'Controparte';
  return 'Agente';
}

/* Ruoli assegnabili da chi gestisce i ruoli: il superadmin assegna tutto
 * (compresi gli amministratori di reparto), un amministratore solo
 * chief/agente/esterno — il server rispetta la stessa matrice. */
export function ruoliAssegnabili(ruoloRichiedente: Ruolo): Ruolo[] {
  if (ruoloRichiedente === 'superadmin') return ['superadmin', 'admin', 'chief', 'agente', 'esterno'];
  if (ruoloRichiedente === 'admin') return ['chief', 'agente', 'esterno'];
  return [];
}

/* Elimina chat PER TUTTI (solo superadmin): purge admin della stanza sul
 * server — la chat sparisce davvero per ogni membro, messaggi compresi.
 * Diversa dallo swipe "Elimina", che vale solo per chi la usa. */
export async function eliminaPerTutti(matrixToken: string, roomId: string): Promise<{ ok: boolean; error?: string }> {
  try {
    const res = await fetch(`${chatApiBase()}/chat/elimina`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: matrixToken, roomId }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data || !data.ok) return { ok: false, error: (data && data.error) || `Errore ${res.status}` };
    return { ok: true };
  } catch {
    return { ok: false, error: 'Server non raggiungibile: riprova tra poco.' };
  }
}
/* ─── Notifiche a app chiusa (Web Push) ───────────────────────────────────
 * La chiave VAPID e la gateway non stanno piu' nelle env del frontend: le
 * pubblica l'API (POST /chat/push/chiave), che salva anche l'abbonamento
 * (POST /chat/push/registra) e lo disattiva (POST /chat/push/disattiva). */

export async function statoPushV6(
  matrixToken: string,
): Promise<{ ok: boolean; attivo?: boolean; chiavePubblica?: string; gateway?: string; error?: string }> {
  try {
    const res = await fetch(`${chatApiBase()}/chat/push/chiave`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: matrixToken }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data || !data.ok) return { ok: false, error: (data && data.error) || `Errore ${res.status}` };
    return { ok: true, attivo: !!data.attivo, chiavePubblica: data.chiavePubblica, gateway: data.gateway };
  } catch {
    return { ok: false, error: 'Server non raggiungibile: riprova tra poco.' };
  }
}
/* ─── Debrief guidato (il bot intervista per riunioni fuori da V6 Chat) ───
 * Azioni: 'avvia' apre/riprende l'intervista, 'risposta' risponde alla
 * domanda corrente ('ok' tiene quella attuale in correzione), 'annulla'
 * ferma tutto, 'leggi' porta le risposte per il modulo di correzione,
 * 'modifica' ripubblica il debrief come versione aggiornata. */

export interface RispostaGuidatoV6 {
  ok: boolean;
  /* Motivo dell'API in errore ('nessuna', 'fuori_dalla_chat', 'completa',
   * ...): il client lo usa per capire quando tacere e inviare come messaggio
   * normale invece di bloccare l'utente (deadlock del debrief guidato). */
  motivo?: string;
  error?: string;
  /* avvia/risposta */
  completa?: boolean;
  step?: number;
  totale?: number;
  correzione?: boolean;
  /* alla fine (completa) */
  versione?: number;
  aggiornamento?: boolean;
  testo?: string;
  /* leggi: domande e risposte per il modulo */
  domande?: Array<{ id: string; emoji: string; domanda: string }>;
  risposte?: Array<{ id: string; testo: string }>;
  fonte?: 'guidato' | 'ai';
}

export async function debriefGuidatoV6(
  matrixToken: string,
  roomId: string,
  azione: 'avvia' | 'risposta' | 'annulla' | 'leggi' | 'modifica',
  extra?: { risposta?: string; risposte?: Array<{ id: string; testo: string }> },
): Promise<RispostaGuidatoV6> {
  try {
    const res = await fetch(`${chatApiBase()}/chat/debrief/guidato`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: matrixToken, roomId, azione, ...extra }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data || !data.ok) {
      return { ok: false, motivo: (data && data.motivo) || undefined, error: (data && data.error) || `Errore ${res.status}` };
    }
    return data as RispostaGuidatoV6;
  } catch {
    return { ok: false, error: 'Server non raggiungibile: riprova tra poco.' };
  }
}
export async function attivaPushV6(
  matrixToken: string,
  sottoscrizione: { endpoint?: string; keys?: Record<string, string> },
  dispositivo: string,
): Promise<{ ok: boolean; error?: string }> {
  try {
    const res = await fetch(`${chatApiBase()}/chat/push/registra`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: matrixToken, sottoscrizione, dispositivo }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data || !data.ok) return { ok: false, error: (data && data.error) || `Errore ${res.status}` };
    return { ok: true };
  } catch {
    return { ok: false, error: 'Server non raggiungibile: riprova tra poco.' };
  }
}

export async function disattivaPushV6(matrixToken: string): Promise<{ ok: boolean; error?: string }> {
  try {
    const res = await fetch(`${chatApiBase()}/chat/push/disattiva`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: matrixToken }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data || !data.ok) return { ok: false, error: (data && data.error) || `Errore ${res.status}` };
    return { ok: true };
  } catch {
    return { ok: false, error: 'Server non raggiungibile: riprova tra poco.' };
  }
}
/* ─── Email di riepilogo del debrief ───
 * 'anteprima' porta testo, oggetto e agenti contattabili (email dal registro);
 * 'invia' manda a chi ha chiesto il debrief con CC = agenti scelti + esterni
 * (validati dal server, max 12 destinatari), con o senza il PDF allegato. */

export interface RispostaEmailDebriefV6 {
  ok: boolean;
  error?: string;
  /* anteprima */
  oggetto?: string;
  testo?: string;
  versione?: number;
  chat?: string;
  agenti?: Array<{ utente: string; nome: string; email: string; ruolo: string }>;
  miaEmail?: string;
  /* invia */
  destinatari?: string[];
  senzaEmail?: string[];
  allegato?: boolean;
}

export async function debriefEmailV6(
  matrixToken: string,
  roomId: string,
  azione: 'anteprima' | 'invia',
  extra?: { ccAgenti?: string[]; ccEsterni?: string[]; allega?: boolean },
): Promise<RispostaEmailDebriefV6> {
  try {
    const res = await fetch(`${chatApiBase()}/chat/debrief/email`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: matrixToken, roomId, azione, ...extra }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data || !data.ok) return { ok: false, error: (data && data.error) || `Errore ${res.status}` };
    return data as RispostaEmailDebriefV6;
  } catch {
    return { ok: false, error: 'Server non raggiungibile: riprova tra poco.' };
  }
}
