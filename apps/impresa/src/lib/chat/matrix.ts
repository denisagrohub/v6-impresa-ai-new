export interface Session {
  baseUrl: string;
  userId: string;
  accessToken: string;
  deviceId: string;
}

export interface RoomInfo {
  id: string;
  name: string;
  topic: string;
  isSpace: boolean;
  parentId: string | null;
  childIds: string[];
  memberCount: number;
  lastActivity: number;
  encrypted: boolean;
  /* 'bianco' = trattativa con controparte esterna (stiletto visivo dedicato). */
  tipo?: string;
  /* ID Matrix dei membri che hanno effettuato il join (per riutilizzare le
   * chat dirette esistenti invece di crearne una per ogni tocco). */
  membri?: string[];
  /* La stanza non esiste piu' sul server (purgata): residuo di vecchi test.
   * L'elenco la nasconde invece di mostrare l'ID grezzo. */
  fantasma?: boolean;
}

/* Stato di attività di una persona (presenza Matrix: è il meccanismo con cui
 * WhatsApp/Telegram mostrano «online» e «ultimo accesso»). */
export interface StatoPresenza {
  presenza: 'online' | 'unavailable' | 'offline';
  attivoOra: boolean;
  ultimoAccessoAgo: number;
  messaggio?: string;
}

export interface ChatMessage {
  id: string;
  roomId: string;
  sender: string;
  body: string;
  ts: number;
  pending?: boolean;
  /* 'debrief' = riassunto della discussione (bot o manuale), 'call' = annuncio
   * di call avviata/terminata, 'sondaggio' = domanda con opzioni votabili,
   * 'guidato' = domanda del debrief guidato (il bot intervista in chat).
   * Assente = messaggio normale. */
  tipo?: 'normale' | 'debrief' | 'call' | 'sondaggio' | 'menu' | 'guidato';
  /* Solo per tipo 'guidato': passo dell'intervista del bot. */
  guidato?: { step: number; totale: number; domanda: string };
  /* Solo per tipo 'sondaggio': domanda e opzioni votabili (reazioni chiavate). */
  sondaggio?: { domanda: string; opzioni: string[] };
  /* Solo per tipo 'menu': pulsanti della guida — al tocco il bot spiega. */
  menu?: Array<{ id: string; emoji: string; titolo: string }>;
  versione?: number;
  aggiornamento?: boolean;
  /* Solo per tipo 'call': azione speciale del bot, es. 'promemoria-debrief'
   * (il bot scrive a fine+30min per ricordare il debrief della call). */
  azione?: string;
  /* File allegato (m.file/m.image/m.audio/m.video): url e' mxc://, il download
   * passa dal homeserver col token di sessione (media autenticato). */
  allegato?: { nome: string; url: string; mimetype: string; size: number; msgtype: string; cifrato?: { iv: string } };
  /* Messaggio a cui questo risponde (m.in_reply_to): autore e testo citati. */
  rispostaA?: { id: string; autore: string; testo: string };
  /* Reazioni aggregate per emoji: { emoji: { count, mioEventId } }. */
  reazioni?: Record<string, { count: number; mioEventId?: string }>;
  /* Il messaggio e' stato modificato (m.replace aggregato). */
  modificato?: boolean;
}

/* Dispositivo/sessione attiva dell'account (GET /devices): da cui far girare
 * la gestione delle sessioni in-app (revoke con password, esci da tutti). */
export interface Dispositivo {
  device_id: string;
  display_name?: string;
  last_seen_ts?: number;
  last_seen_ip?: string;
}

/* Eventi effimeri del sync (NON nella timeline): typing e ricevute di lettura.
 * E' il meccanismo con cui WhatsApp mostra "sta scrivendo..." e "Visto". */
export interface EventoEphemeral {
  roomId: string;
  typing?: string[];
  /* eventId -> timestamp dell'ultima ricevuta m.read. */
  ricevute?: Record<string, number>;
}

/* Estrae il target (event_id) di una relazione (m.relates_to) da un evento. */
function targetRelazione(ev: { content?: { 'm.relates_to'?: { rel_type?: string; event_id?: string; 'm.in_reply_to'?: { event_id?: string } } } }): string {
  const rel = ev.content?.['m.relates_to'];
  return rel?.event_id || rel?.['m.in_reply_to']?.event_id || '';
}

const MSGTYPE_ALLEGATI = ['m.file', 'm.image', 'm.audio', 'm.video'];
const TIPO_SONDAGGIO = 'it.v6.sondaggio';
/* Messaggio-menu della guida (bot): body leggibile + pulsanti in v6menu. */
const TIPO_MENU = 'it.v6.menu';

const SESSION_KEY = 'v6chat.session';

export function defaultHomeserver(): string {
  return process.env.NEXT_PUBLIC_V6CHAT_HOMESERVER || 'https://v6chat-synapse.onrender.com';
}

export function loadSession(): Session | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(SESSION_KEY);
    return raw ? (JSON.parse(raw) as Session) : null;
  } catch {
    return null;
  }
}

export function saveSession(session: Session): void {
  window.localStorage.setItem(SESSION_KEY, JSON.stringify(session));
}

export function clearSession(): void {
  window.localStorage.removeItem(SESSION_KEY);
}

let txnCounter = 0;

/* Raggruppa l'array di eventi di stato di GET /state in una mappa per tipo:
 * e' la forma che il resto di getRoomInfo sa leggere. */
function raggruppaStato(
  eventi: Array<{ type?: string; state_key?: string; content?: unknown }>,
): { [key: string]: unknown[] } {
  const mappa: { [key: string]: unknown[] } = {};
  for (const ev of eventi || []) {
    if (!ev || typeof ev.type !== 'string') continue;
    if (!mappa[ev.type]) mappa[ev.type] = [];
    mappa[ev.type].push(ev);
  }
  return mappa;
}

export function nextTxnId(): string {
  txnCounter += 1;
  return `v6chat-${Date.now()}-${txnCounter}`;
}

export async function login(baseUrl: string, username: string, password: string): Promise<Session> {
  const res = await fetch(`${baseUrl}/_matrix/client/v3/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      type: 'm.login.password',
      identifier: { type: 'm.id.user', user: username },
      password,
      initial_device_display_name: 'V6 Chat',
    }),
  });
  const data = await res.json();
  if (!res.ok) {
    throw new Error(data.error === 'M_FORBIDDEN' ? 'Credenziali non valide' : data.error || 'Accesso non riuscito');
  }
  return {
    baseUrl,
    userId: data.user_id,
    accessToken: data.access_token,
    deviceId: data.device_id,
  };
}

export interface TimelineEvent {
  type: string;
  room_id?: string;
  event_id?: string;
  sender?: string;
  origin_server_ts?: number;
  state_key?: string;
  redacts?: string;
  content?: {
    msgtype?: string;
    body?: string;
    name?: string;
    topic?: string;
    membership?: string;
    room_type?: string;
    via?: string[];
    tipo?: string;
    versione?: number;
    aggiornamento?: boolean;
    azione?: string;
    guidato?: { step?: number; totale?: number; domanda?: string };
    url?: string;
    v6menu?: unknown;
    info?: { mimetype?: string; size?: number; duration?: number };
    'm.relates_to'?: { rel_type?: string; event_id?: string; key?: string; 'm.in_reply_to'?: { event_id?: string } };
    'm.new_content'?: { body?: string; msgtype?: string };
  };
}

/* Cache degli URL blob degli allegati (per <audio>/<img> senza ri-scaricare). */
const urlAllegatiCache = new Map<string, string>();

/* La rubrica e il registro portano spesso il localpart ('denis.deste'), ma
 * Synapse vuole l'mxid completo negli inviti: completiamo col dominio del
 * nostro stesso account (stesso homeserver). */
function completaMxid(u: string, selfMxid: string): string {
  const s = String(u || '').trim().toLowerCase();
  if (!s) return s;
  if (s.startsWith('@') && s.includes(':')) return s;
  const dominio = selfMxid.slice(selfMxid.indexOf(':') + 1) || '';
  return '@' + s.replace(/^@/, '') + (dominio ? ':' + dominio : '');
}

export class V6ChatClient {
  private session: Session;
  private syncSince: string | null = null;

  constructor(session: Session) {
    this.session = session;
  }

  get userId(): string {
    return this.session.userId;
  }

  /* Token Matrix della sessione (per le chiamate API che non passano dal client). */
  get accessToken(): string {
    return this.session.accessToken;
  }

  private async api<T>(method: string, path: string, body?: unknown): Promise<T> {
    const res = await fetch(`${this.session.baseUrl}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${this.session.accessToken}`,
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    const data = await res.json();
    if (!res.ok) {
      if (res.status === 401 && data.errcode === 'M_UNKNOWN_TOKEN') {
        /* Prima di buttare la sessione chiediamo conferma al server: un 401
         * spurio (deploy, lag, un istante di rete) non deve costare all'utente
         * il login di nuovo. Solo un rifiuto esplicito di /whoami revoca. */
        let confermatoMorto = false;
        try {
          const chk = await fetch(`${this.session.baseUrl}/_matrix/client/v3/account/whoami`, {
            headers: { Authorization: `Bearer ${this.session.accessToken}` },
          });
          const cd = await chk.json().catch(() => ({}));
          if (chk.status === 401 && cd.errcode === 'M_UNKNOWN_TOKEN') confermatoMorto = true;
        } catch {
          /* server irraggiungibile: non e' una prova che il token sia morto */
        }
        if (confermatoMorto) {
          clearSession();
          if (typeof window !== 'undefined') window.location.reload();
        }
      }
      throw new Error(data.error || `Errore ${res.status}`);
    }
    return data as T;
  }

  private async get<T>(path: string): Promise<T> {
    return this.api<T>('GET', path);
  }

  private async post<T>(path: string, body: unknown): Promise<T> {
    return this.api<T>('POST', path, body);
  }

  private async put<T>(path: string, body: unknown): Promise<T> {
    return this.api<T>('PUT', path, body);
  }

  async getJoinedRooms(): Promise<string[]> {
    const data = await this.get<{ joined_rooms: string[] }>('/_matrix/client/v3/joined_rooms');
    return data.joined_rooms;
  }

  async getRoomInfo(roomId: string): Promise<RoomInfo> {
    /* GET /state risponde con un ARRAY di eventi di stato (spec Matrix);
     * raggruppiamo per tipo per leggere i content con facilita'. Prima
     * trattavamo la risposta come oggetto gia' raggruppato: ogni lettura
     * (nome, tipo tavolo, membri) restava vuota e l'app mostrava 'Chat
     * senza nome' e tavoli invisibili. Accettiamo entrambe le forme. */
    let events: { [key: string]: unknown[] };
    try {
      const grezzo = await this.get<unknown>(
        `/_matrix/client/v3/rooms/${encodeURIComponent(roomId)}/state`,
      );
      events = Array.isArray(grezzo)
        ? raggruppaStato(grezzo as Array<{ type?: string; state_key?: string; content?: unknown }>)
        : (grezzo as { [key: string]: unknown[] });
    } catch {
      /* Stanza purgata o non piu' accessibile (residuo di vecchi test):
       * la segnaliamo come fantasma, l'elenco la nasconde. */
      return {
        id: roomId,
        name: roomId,
        topic: '',
        isSpace: false,
        parentId: null,
        childIds: [],
        memberCount: 0,
        lastActivity: 0,
        encrypted: false,
        fantasma: true,
      };
    }
    const info: RoomInfo = {
      id: roomId,
      name: roomId,
      topic: '',
      isSpace: false,
      parentId: null,
      childIds: [],
      memberCount: 0,
      lastActivity: Date.now(),
      encrypted: false,
    };
    for (const ev of events['it.v6.tipo'] || []) {
      const content = (ev as { content?: { tipo?: string } }).content || {};
      if (content.tipo) info.tipo = content.tipo;
    }
    for (const ev of events['m.room.create'] || []) {
      /* createRoom mette il flag space in content.type; alcuni client/server
       * usano la variante room_type: accettiamo entrambe. */
      const content = (ev as { content?: { type?: string; room_type?: string } }).content || {};
      info.isSpace = content.type === 'm.space' || content.room_type === 'm.space';
    }
    for (const ev of events['m.room.name'] || []) {
      const content = (ev as { content?: { name?: string } }).content || {};
      if (content.name) info.name = content.name;
    }
    for (const ev of events['m.room.topic'] || []) {
      const content = (ev as { content?: { topic?: string } }).content || {};
      if (content.topic) info.topic = content.topic;
    }
    for (const ev of events['m.room.encryption'] || []) {
      info.encrypted = true;
    }
    for (const ev of events['m.space.child'] || []) {
      const evAny = ev as { state_key?: string; content?: { via?: string[] } };
      if (evAny.state_key && evAny.content && evAny.content.via) {
        info.childIds.push(evAny.state_key);
      }
    }
    for (const ev of events['m.room.member'] || []) {
      const evAny = ev as { state_key?: string; content?: { membership?: string } };
      if (evAny.content && evAny.content.membership === 'join') {
        info.memberCount += 1;
        if (evAny.state_key) {
          if (!info.membri) info.membri = [];
          info.membri.push(evAny.state_key);
        }
      }
    }
    /* Le chat senza titolo (vecchie dirette, chat interne) non devono comparire
     * come ID grezzi nel menu: se siamo in due si chiama come l'altra persona,
     * se siamo in piu' di due e' una chat di gruppo. */
    if (info.name === roomId) {
      const altri = (info.membri || []).filter((m) => m !== this.userId);
      if (altri.length === 1) info.name = displayName(altri[0]);
      else if (info.membri && info.membri.length > 2) info.name = 'Chat di gruppo';
      else if ((info.membri || []).length <= 1) info.name = 'Chat senza nome';
    }
    return info;
  }

  /* Presenza di una persona: null se l'homeserver non risponde o ha la
   * presenza disattivata (l'interfaccia mostra «—» e nessun errore). */
  async getPresenza(userId: string): Promise<StatoPresenza | null> {
    try {
      const data = await this.get<{
        presence: string;
        currently_active?: boolean;
        last_active_ago?: number;
        status_msg?: string;
      }>(`/_matrix/client/v3/presence/${encodeURIComponent(userId)}/status`);
      return {
        presenza:
          data.presence === 'online' ? 'online' : data.presence === 'unavailable' ? 'unavailable' : 'offline',
        attivoOra: !!data.currently_active,
        ultimoAccessoAgo: data.last_active_ago ?? 0,
        messaggio: data.status_msg || undefined,
      };
    } catch {
      return null;
    }
  }

  /* Chat diretta con una persona (senza nome: il titolo è il contatto).
   * is_direct + preset trusted_private_chat sono la convenzione Matrix. */
  async createDM(userId: string): Promise<string> {
    const data = await this.post<{ room_id: string }>('/_matrix/client/v3/createRoom', {
      name: displayName(userId),
      preset: 'trusted_private_chat',
      is_direct: true,
      invite: [completaMxid(userId, this.session.userId)],
    });
    return data.room_id;
  }

  /* Cronologia con aggregazione enterprise: reazioni (m.reaction aggregate
   * per emoji), modifiche (m.replace: ultima vince, "(modificato)"), cancelli
   * (m.room.redaction: il messaggio sparisce) e risposte (m.in_reply_to). */
  async getMessages(roomId: string, limit = 60): Promise<ChatMessage[]> {
    const data = await this.get<{ chunk?: unknown[] }>(
      `/_matrix/client/v3/rooms/${encodeURIComponent(roomId)}/messages?dir=b&limit=${limit}&filter=${encodeURIComponent(
        '{"types":["m.room.message","m.reaction","m.room.redaction","' + TIPO_SONDAGGIO + '"]}',
      )}`,
    );
    const chunk = data.chunk || [];
    const messaggi = new Map<string, ChatMessage>();
    const reazioni = new Map<string, Record<string, { count: number; mioEventId?: string }>>();
    const sostituzioni: Array<{ target: string; body?: string }> = [];
    const redatti = new Set<string>();
    for (const ev of chunk) {
      const e = ev as {
        event_id?: string;
        sender?: string;
        type?: string;
        redacts?: string;
        content?: {
          msgtype?: string;
          body?: string;
          url?: string;
          info?: { mimetype?: string; size?: number };
          versione?: number;
          aggiornamento?: boolean;
          azione?: string;
          guidato?: { step?: number; totale?: number; domanda?: string };
          'm.relates_to'?: { rel_type?: string; event_id?: string; key?: string; 'm.in_reply_to'?: { event_id?: string } };
          'm.new_content'?: { body?: string; msgtype?: string };
          domanda?: unknown;
          opzioni?: unknown;
          v6menu?: unknown;
          v6cifrato?: { iv?: string };
        };
      };
      if (e.type === 'm.room.redaction') {
        if (e.redacts) redatti.add(e.redacts);
        continue;
      }
      if (e.type === 'm.reaction') {
        const target = targetRelazione(e);
        const chiave = e.content?.['m.relates_to']?.key;
        if (!target || !chiave) continue;
        if (!reazioni.has(target)) reazioni.set(target, {});
        const gruppo = reazioni.get(target)!;
        const corrente = gruppo[chiave] || { count: 0 };
        gruppo[chiave] = {
          count: corrente.count + 1,
          mioEventId: e.sender === this.session.userId ? e.event_id : corrente.mioEventId,
        };
        continue;
      }
      if (!e.event_id) continue;
      /* Sondaggio: evento timeline dedicato, i voti sono reazioni chiavate. */
      if (e.type === TIPO_SONDAGGIO) {
        const contenuto = e.content as { domanda?: unknown; opzioni?: unknown } | undefined;
        const opzioni = Array.isArray(contenuto?.opzioni) ? (contenuto!.opzioni as unknown[]).map(String) : [];
        messaggi.set(e.event_id, {
          id: e.event_id,
          roomId,
          sender: e.sender || '',
          body: String(contenuto?.domanda || ''),
          ts: (e as { origin_server_ts?: number }).origin_server_ts || Date.now(),
          tipo: 'sondaggio',
          sondaggio: { domanda: String(contenuto?.domanda || ''), opzioni },
        });
        continue;
      }
      const rel = e.content?.['m.relates_to'];
      /* Le modifiche (m.replace) non sono messaggi: sostituiscono l'originale.
       * Si raccolgono e si applicano DOPO il giro completo: con dir=b il chunk
       * e' newest-first, la modifica arriva prima dell'originale e la mappa
       * non e' ancora pronta. */
      if (rel?.rel_type === 'm.replace') {
        const target = rel.event_id || '';
        if (target) sostituzioni.push({ target, body: e.content?.['m.new_content']?.body });
        continue;
      }
      const msgtype = e.content?.msgtype || '';
      if (
        msgtype !== 'm.text' &&
        msgtype !== 'm.emote' &&
        msgtype !== 'm.notice' &&
        msgtype !== 'it.v6.debrief' &&
        msgtype !== 'it.v6.call' &&
        msgtype !== TIPO_MENU &&
        !MSGTYPE_ALLEGATI.includes(msgtype)
      ) {
        continue;
      }
      const allegato = MSGTYPE_ALLEGATI.includes(msgtype) && e.content?.url
        ? {
            nome: e.content?.body || 'file',
            url: e.content.url,
            mimetype: e.content?.info?.mimetype || 'application/octet-stream',
            size: e.content?.info?.size || 0,
            msgtype,
            cifrato: e.content?.v6cifrato && e.content.v6cifrato.iv ? { iv: String(e.content.v6cifrato.iv) } : undefined,
          }
        : undefined;
      /* Debrief guidato: il bot posta la domanda come m.text con il campo
       * guidato {step, totale, domanda} nel content. */
      const guidatoField = e.content?.guidato as { step?: unknown; totale?: unknown; domanda?: unknown } | undefined;
      const guidato =
        guidatoField && typeof guidatoField === 'object'
          ? {
              step: typeof guidatoField.step === 'number' ? guidatoField.step : 0,
              totale: typeof guidatoField.totale === 'number' ? guidatoField.totale : 5,
              domanda: typeof guidatoField.domanda === 'string' ? guidatoField.domanda : '',
            }
          : undefined;
      const tipo: ChatMessage['tipo'] =
        guidato
          ? 'guidato'
          : msgtype === 'it.v6.debrief'
            ? 'debrief'
            : msgtype === 'it.v6.call'
              ? 'call'
              : msgtype === TIPO_MENU
                ? 'menu'
                : 'normale';
      /* Menu guida: le voci arrivano in content.v6menu (fallback: niente card). */
      const menu =
        msgtype === TIPO_MENU && Array.isArray(e.content?.v6menu)
          ? (e.content.v6menu as unknown[])
              .filter((v): v is { id: string; emoji?: string; titolo: string } =>
                !!v && typeof v === 'object' && typeof (v as { id?: unknown }).id === 'string' && typeof (v as { titolo?: unknown }).titolo === 'string'
              )
              .slice(0, 12)
              .map((v) => ({ id: v.id, emoji: typeof v.emoji === 'string' ? v.emoji : '🔹', titolo: v.titolo }))
          : undefined;
      const rispostaAId = rel?.['m.in_reply_to']?.event_id || '';
      messaggi.set(e.event_id, {
        id: e.event_id,
        roomId,
        sender: e.sender || '',
        body: e.content?.body || '',
        ts: (e as { origin_server_ts?: number }).origin_server_ts || Date.now(),
        tipo,
        guidato,
        menu,
        versione: e.content?.versione,
        aggiornamento: e.content?.aggiornamento,
        azione: e.content?.azione,
        allegato,
        rispostaA: rispostaAId ? { id: rispostaAId, autore: '', testo: '' } : undefined,
      });
    }
    for (const s of sostituzioni) {
      const originale = messaggi.get(s.target);
      if (originale) {
        originale.body = s.body || originale.body;
        originale.modificato = true;
      }
    }
    redatti.forEach((id) => messaggi.delete(id));
    /* Le reazioni e le citazioni puntano anche a messaggi fuori dalla pagina
     * scaricata: se non c'e' l'originale si mostra comunque il dato grezzo. */
    const out: ChatMessage[] = [];
    messaggi.forEach((m) => out.push(m));
    for (const m of out) {
      m.reazioni = reazioni.get(m.id);
      if (m.rispostaA) {
        const origine = messaggi.get(m.rispostaA.id);
        m.rispostaA.autore = origine?.sender || '';
        m.rispostaA.testo = origine?.body || '';
      }
    }
    return out.reverse();
  }

  /* Upload di un file verso il homeserver (media autenticato) e invio del
   * messaggio in chat. Limite 10 MB: su Synapse serve un cap chiaro. */
  async inviaFile(roomId: string, file: File): Promise<ChatMessage> {
    if (file.size > 10 * 1024 * 1024) {
      throw new Error('File troppo grande: il limite è 10 MB');
    }
    const res = await fetch(
      `${this.session.baseUrl}/_matrix/client/v3/media/upload?filename=${encodeURIComponent(file.name)}`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${this.session.accessToken}`,
          'Content-Type': file.type || 'application/octet-stream',
        },
        body: file,
      },
    );
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.content_uri) {
      throw new Error(data.error || 'Upload non riuscito: riprova tra poco.');
    }
    const msgtype = file.type.startsWith('image/')
      ? 'm.image'
      : file.type.startsWith('audio/')
        ? 'm.audio'
        : file.type.startsWith('video/')
          ? 'm.video'
          : 'm.file';
    const txnId = nextTxnId();
    const inviato = await this.put<{ event_id: string }>(
      `/_matrix/client/v3/rooms/${encodeURIComponent(roomId)}/send/m.room.message/${txnId}`,
      {
        msgtype,
        body: file.name,
        url: data.content_uri,
        info: { mimetype: file.type || 'application/octet-stream', size: file.size },
      },
    );
    return {
      id: inviato.event_id,
      roomId,
      sender: this.session.userId,
      body: file.name,
      ts: Date.now(),
      allegato: {
        nome: file.name,
        url: data.content_uri,
        mimetype: file.type || 'application/octet-stream',
        size: file.size,
        msgtype,
      },
    };
  }

  /* Scarica un allegato (mxc://) col token di sessione: Synapse serve media
   * autenticato, il link nudo non basterebbe. */
  async scaricaAllegato(mxcUrl: string, nome: string): Promise<void> {
    const blob = await this.scaricaBlob(mxcUrl);
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = nome;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 5000);
  }

  /* Scarica l'allegato come Blob (senza salvare): serve ai file cifrati,
   * che vanno decifrati nel browser prima del salvataggio. */
  async scaricaBlob(mxcUrl: string): Promise<Blob> {
    const senza = mxcUrl.replace(/^mxc:\/\//, '');
    const res = await fetch(`${this.session.baseUrl}/_matrix/client/v1/media/download/${senza}`, {
      headers: { Authorization: `Bearer ${this.session.accessToken}` },
    });
    if (!res.ok) throw new Error('Download non riuscito');
    return res.blob();
  }

  /* Upload generico di un media (avatar, allegati cifrati): ritorna l'uri mxc. */
  async caricaMedia(blob: Blob, nome: string, mimetype: string): Promise<string> {
    const res = await fetch(
      `${this.session.baseUrl}/_matrix/client/v3/media/upload?filename=${encodeURIComponent(nome)}`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${this.session.accessToken}`,
          'Content-Type': mimetype || 'application/octet-stream',
        },
        body: blob,
      },
    );
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.content_uri) throw new Error(data.error || 'Upload non riuscito');
    return String(data.content_uri);
  }

  /* Allegato riservato: il file viene CIFRATO nel browser prima dell'upload
   * (AES-GCM con chiave derivata dalla passphrase del tavolo). Sul server
   * resta un blob illeggibile: nemmeno chi accede al DB lo apre. */
  async inviaFileCifrato(
    roomId: string,
    file: File,
    passphrase: string,
  ): Promise<ChatMessage> {
    if (file.size > 10 * 1024 * 1024) {
      throw new Error('File troppo grande: il limite è 10 MB');
    }
    const { cifraBlob } = await import('./cifrario');
    const { blob, iv } = await cifraBlob(file, passphrase, roomId);
    const mxc = await this.caricaMedia(blob, file.name + '.v6enc', 'application/octet-stream');
    const txnId = nextTxnId();
    const inviato = await this.put<{ event_id: string }>(
      `/_matrix/client/v3/rooms/${encodeURIComponent(roomId)}/send/m.room.message/${txnId}`,
      {
        msgtype: 'm.file',
        body: '🔒 ' + file.name,
        url: mxc,
        info: { mimetype: 'application/octet-stream', size: blob.size },
        v6cifrato: { kdf: 'pbkdf2-100k', iv },
      },
    );
    return {
      id: inviato.event_id,
      roomId,
      sender: this.session.userId,
      body: '🔒 ' + file.name,
      ts: Date.now(),
      allegato: {
        nome: file.name,
        url: mxc,
        mimetype: 'application/octet-stream',
        size: blob.size,
        msgtype: 'm.file',
        cifrato: { iv },
      },
    };
  }

  /* Decifra e salva un allegato riservato (passphrase = quella del tavolo). */
  async scaricaAllegatoCifrato(
    mxcUrl: string,
    nome: string,
    passphrase: string,
    iv: string,
    roomId: string,
  ): Promise<void> {
    const { decifraBlob } = await import('./cifrario');
    const blob = await this.scaricaBlob(mxcUrl);
    const chiaro = await decifraBlob(blob, passphrase, roomId, iv);
    const url = URL.createObjectURL(chiaro);
    const a = document.createElement('a');
    a.href = url;
    a.download = nome.replace(/^🔒 /, '');
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 5000);
  }

  /* ── Messaggi fissati (pin): regole/indirizzi sempre in cima alla chat ── */

  async leggiFissati(roomId: string): Promise<string[]> {
    try {
      const data = await this.get<{ pinned?: string[] }>(
        `/_matrix/client/v3/rooms/${encodeURIComponent(roomId)}/state/m.room.pinned_events/`,
      );
      return Array.isArray(data.pinned) ? data.pinned : [];
    } catch {
      return []; /* nessun pin (404) o niente permessi: elenco vuoto */
    }
  }

  async fissaMessaggio(roomId: string, eventId: string, fissato: boolean): Promise<void> {
    const correnti = await this.leggiFissati(roomId);
    const nuovo = fissato
      ? correnti.includes(eventId)
        ? correnti
        : [...correnti, eventId]
      : correnti.filter((id) => id !== eventId);
    await this.put(`/_matrix/client/v3/rooms/${encodeURIComponent(roomId)}/state/m.room.pinned_events/`, {
      pinned: nuovo,
    });
  }

  /* ── Profili: foto e nome visualizzato (Matrix profile) ── */

  async profiloDi(mxid: string): Promise<{ nome?: string; avatarUrl?: string }> {
    try {
      const data = await this.get<{ displayname?: string; avatar_url?: string }>(
        `/_matrix/client/v3/profile/${encodeURIComponent(mxid)}`,
      );
      return { nome: data.displayname || undefined, avatarUrl: data.avatar_url || undefined };
    } catch {
      return {};
    }
  }

  async impostaAvatar(file: Blob, nome: string, mimetype: string): Promise<void> {
    const mxc = await this.caricaMedia(file, nome, mimetype);
    await this.put(
      `/_matrix/client/v3/profile/${encodeURIComponent(this.session.userId)}/avatar_url`,
      { avatar_url: mxc },
    );
  }

  async impostaNomeVisualizzato(nome: string): Promise<void> {
    await this.put(
      `/_matrix/client/v3/profile/${encodeURIComponent(this.session.userId)}/displayname`,
      { displayname: nome },
    );
  }

  /* ── Fase della trattativa sul tavolo (evento it.v6.fase) ── */

  async leggiFaseTavolo(tavoloId: string): Promise<{ fase: string; esito: string } | null> {
    try {
      const data = await this.get<{ fase?: string; esito?: string }>(
        `/_matrix/client/v3/rooms/${encodeURIComponent(tavoloId)}/state/it.v6.fase/${encodeURIComponent(tavoloId)}`,
      );
      return { fase: String(data.fase || ''), esito: String(data.esito || '') };
    } catch {
      return null; /* 404: fase mai impostata */
    }
  }

  async impostaFaseTavolo(tavoloId: string, fase: string, esito: string): Promise<void> {
    await this.put(
      `/_matrix/client/v3/rooms/${encodeURIComponent(tavoloId)}/state/it.v6.fase/${encodeURIComponent(tavoloId)}`,
      { fase, esito, da: this.session.userId, ts: Date.now() },
    );
  }

  /* ── Task del tavolo (eventi di stato it.v6.task/<id>) ── */

  async leggiTask(tavoloId: string): Promise<Array<{ id: string; testo: string; assegnatoA: string; fatta: boolean; da: string; ts: number }>> {
    const stato = await this.get<Array<{ type?: string; state_key?: string; content?: Record<string, unknown> }>>(
      `/_matrix/client/v3/rooms/${encodeURIComponent(tavoloId)}/state`,
    );
    const tasks: Array<{ id: string; testo: string; assegnatoA: string; fatta: boolean; da: string; ts: number }> = [];
    for (const ev of Array.isArray(stato) ? stato : []) {
      if (ev.type !== 'it.v6.task' || !ev.state_key || !ev.content) continue;
      const c = ev.content as Record<string, unknown>;
      tasks.push({
        id: ev.state_key,
        testo: String(c.testo || ''),
        assegnatoA: String(c.assegnatoA || ''),
        fatta: !!c.fatta,
        da: String(c.da || ''),
        ts: Number(c.ts || 0),
      });
    }
    return tasks.sort((a, b) => Number(a.fatta) - Number(b.fatta) || a.ts - b.ts);
  }

  async scriviTask(tavoloId: string, id: string, dati: { testo: string; assegnatoA: string; fatta: boolean }): Promise<void> {
    await this.put(
      `/_matrix/client/v3/rooms/${encodeURIComponent(tavoloId)}/state/it.v6.task/${encodeURIComponent(id)}`,
      { ...dati, da: this.session.userId, ts: Date.now() },
    );
  }

  async cancellaTask(tavoloId: string, id: string): Promise<void> {
    await this.put(
      `/_matrix/client/v3/rooms/${encodeURIComponent(tavoloId)}/state/it.v6.task/${encodeURIComponent(id)}`,
      {},
    );
  }

  /* ── Sondaggi: evento timeline it.v6.sondaggio, voto = reazione chiavata ── */

  async inviaSondaggio(roomId: string, domanda: string, opzioni: string[]): Promise<string> {
    const txnId = nextTxnId();
    const inviato = await this.put<{ event_id: string }>(
      `/_matrix/client/v3/rooms/${encodeURIComponent(roomId)}/send/${encodeURIComponent(TIPO_SONDAGGIO)}/${txnId}`,
      { domanda, opzioni },
    );
    return inviato.event_id;
  }

  async votaSondaggio(roomId: string, sondaggioId: string, opzione: string): Promise<void> {
    await this.inviaReazione(roomId, sondaggioId, '📊 ' + opzione);
  }

  /* ── Livelli di potere: per la bacheca in sola lettura e i gate di fase ── */

  async mioLivello(roomId: string): Promise<number> {
    try {
      const pl = await this.get<{
        users?: Record<string, number>;
        users_default?: number;
      }>(
        `/_matrix/client/v3/rooms/${encodeURIComponent(roomId)}/state/m.room.power_levels/`,
      );
      const mio = pl.users && pl.users[this.session.userId];
      return typeof mio === 'number' ? mio : (pl.users_default ?? 0);
    } catch {
      return 0;
    }
  }

  /* Invio messaggio (o risposta quotata: m.in_reply_to + blockquote nel
   * formatted_body, la convenzione Matrix che i client rendono come citazione). */
  async sendMessage(roomId: string, body: string, replyTo?: string): Promise<ChatMessage> {
    const txnId = nextTxnId();
    const content: Record<string, unknown> = { msgtype: 'm.text', body };
    if (replyTo) {
      content['m.relates_to'] = { 'm.in_reply_to': { event_id: replyTo } };
      const citato = body
        .split('\n')
        .map((riga) => `> ${riga}`)
        .join('\n');
      content.formatted_body = `<mx-reply><blockquote><a href="matrix:roomid/${roomId}">In risposta</a><br>${citato.replace(/[<>&]/g, '')}</blockquote></mx-reply>${body.replace(/[<>&]/g, '')}`;
      content.format = 'org.matrix.custom.html';
    }
    const data = await this.put<{ event_id: string }>(
      `/_matrix/client/v3/rooms/${encodeURIComponent(roomId)}/send/m.room.message/${txnId}`,
      content,
    );
    return {
      id: data.event_id,
      roomId,
      sender: this.session.userId,
      body,
      ts: Date.now(),
      rispostaA: replyTo ? { id: replyTo, autore: '', testo: '' } : undefined,
    };
  }

  /* Reazione con emoji (m.reaction, annotazione Matrix): toggle gestito dal
   * client (aggiunge o ridacta la propria). */
  async inviaReazione(roomId: string, eventId: string, emoji: string): Promise<void> {
    const txnId = nextTxnId();
    await this.put(
      `/_matrix/client/v3/rooms/${encodeURIComponent(roomId)}/send/m.reaction/${txnId}`,
      { 'm.relates_to': { rel_type: 'm.annotation', key: emoji, event_id: eventId } },
    );
  }

  async rimuoviReazione(roomId: string, eventIdReazione: string): Promise<void> {
    await this.cancellaMessaggio(roomId, eventIdReazione);
  }

  /* Cancella un messaggio (redaction): visibile solo sui propri (o da chi ha
   * poteri in room: il server decide). */
  async cancellaMessaggio(roomId: string, eventId: string): Promise<void> {
    await this.put(
      `/_matrix/client/v3/rooms/${encodeURIComponent(roomId)}/redact/${encodeURIComponent(eventId)}/${nextTxnId()}`,
      {},
    );
  }

  /* Modifica un messaggio (m.replace): m.new_content porta il testo nuovo. */
  async modificaMessaggio(roomId: string, eventId: string, nuovoTesto: string): Promise<void> {
    const txnId = nextTxnId();
    await this.put(
      `/_matrix/client/v3/rooms/${encodeURIComponent(roomId)}/send/m.room.message/${txnId}`,
      {
        msgtype: 'm.text',
        body: `* ${nuovoTesto}`,
        'm.new_content': { msgtype: 'm.text', body: nuovoTesto },
        'm.relates_to': { rel_type: 'm.replace', event_id: eventId },
      },
    );
  }

  /* Messaggio vocale (come WhatsApp): upload del blob audio + m.audio con
   * la durata in ms, cosi' la bolla mostra la lunghezza. */
  async inviaAudio(roomId: string, blob: Blob, durataSec: number, nome = 'vocale.webm'): Promise<ChatMessage> {
    if (blob.size > 10 * 1024 * 1024) {
      throw new Error('Vocale troppo grande: il limite \u00e8 10 MB');
    }
    const res = await fetch(
      `${this.session.baseUrl}/_matrix/client/v3/media/upload?filename=${encodeURIComponent(nome)}`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${this.session.accessToken}`,
          'Content-Type': blob.type || 'audio/webm',
        },
        body: blob,
      },
    );
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.content_uri) {
      throw new Error(data.error || 'Upload del vocale non riuscito: riprova tra poco.');
    }
    const mimetype = blob.type || 'audio/webm';
    const txnId = nextTxnId();
    const inviato = await this.put<{ event_id: string }>(
      `/_matrix/client/v3/rooms/${encodeURIComponent(roomId)}/send/m.room.message/${txnId}`,
      {
        msgtype: 'm.audio',
        body: nome,
        url: data.content_uri,
        info: { mimetype, size: blob.size, duration: Math.round(durataSec * 1000) },
      },
    );
    return {
      id: inviato.event_id,
      roomId,
      sender: this.session.userId,
      body: nome,
      ts: Date.now(),
      allegato: { nome, url: data.content_uri, mimetype, size: blob.size, msgtype: 'm.audio' },
    };
  }

  /* URL riproducibile di un allegato (object URL con cache): serve per
   * <audio controls> dei vocali e per le immagini in linea. */
  async urlAllegato(mxcUrl: string): Promise<string> {
    const inCache = urlAllegatiCache.get(mxcUrl);
    if (inCache) return inCache;
    const senza = mxcUrl.replace(/^mxc:\/\//, '');
    const res = await fetch(`${this.session.baseUrl}/_matrix/client/v1/media/download/${senza}`, {
      headers: { Authorization: `Bearer ${this.session.accessToken}` },
    });
    if (!res.ok) throw new Error('Download non riuscito');
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    urlAllegatiCache.set(mxcUrl, url);
    return url;
  }

  /* Ricevuta di lettura ("Visto"): il client la manda quando la chat e'
   * aperta e arrivano messaggi nuovi. */
  async inviaRicevuta(roomId: string, eventId: string): Promise<void> {
    try {
      await this.post(`/_matrix/client/v3/rooms/${encodeURIComponent(roomId)}/receipt/m.read/${encodeURIComponent(eventId)}`, {});
    } catch {
      /* la ricevuta e' best-effort: non deve rompere l'uso della chat */
    }
  }

  /* "Sta scrivendo...": PUT typing con throttle gestito dal chiamante. */
  async inviaTyping(roomId: string, attivo: boolean): Promise<void> {
    try {
      await this.put(
        `/_matrix/client/v3/rooms/${encodeURIComponent(roomId)}/typing/${encodeURIComponent(this.session.userId)}?timeout=0`,
        { typing: attivo, timeout: attivo ? 6000 : 0 },
      );
    } catch {
      /* best-effort, come la ricevuta */
    }
  }

  /* Notifiche granulari: regola push per-room (muto = nessuna azione).
   * Fail-safe: se l'homeserver rifiuta la regola si usa localStorage. */
  async impostaMuto(roomId: string, muto: boolean): Promise<void> {
    const regola = { actions: muto ? [] : ['notify', { set_tweak: 'sound', value: 'default' }] };
    try {
      await this.put(
        `/_matrix/client/v3/pushrules/global/room/${encodeURIComponent(roomId)}`,
        regola,
      );
    } catch {
      /* il fallback locale lo gestisce il chiamante */
    }
  }

  /* Archivio delle chat: elenco di roomId conservato nell'account_data globale
   * ('it.v6.archivio') cosi' segue l'utente su ogni dispositivo. Il 404 iniziale
   * e' normale (archivio ancora vuoto): si restituisce elenco vuoto. */
  async leggiArchivio(): Promise<string[]> {
    try {
      const data = await this.get<{ archiviate?: string[] }>(
        `/_matrix/client/v3/user/${encodeURIComponent(this.userId)}/account_data/it.v6.archivio`,
      );
      return Array.isArray(data.archiviate) ? data.archiviate : [];
    } catch {
      return [];
    }
  }

  async impostaArchivio(ids: string[]): Promise<void> {
    await this.put(
      `/_matrix/client/v3/user/${encodeURIComponent(this.userId)}/account_data/it.v6.archivio`,
      { archiviate: ids },
    );
  }

  /* Elimina una chat per questo utente: esce dalla stanza e la "dimentica",
   * cosi' sparisce dall'elenco. La controparte conserva la sua copia; se
   * riscrive (nuovo invito) la chat ricompare. */
  async eliminaChat(roomId: string): Promise<void> {
    await this.post(`/_matrix/client/v3/rooms/${encodeURIComponent(roomId)}/leave`, {});
    await this.post(`/_matrix/client/v3/rooms/${encodeURIComponent(roomId)}/forget`, {});
  }

  /* Ricerca full-text nei messaggi (server-side Matrix search): fallback
   * locale sui messaggi gia' caricati gestito dal client. */
  async cerca(termine: string, limit = 20): Promise<Array<{ roomId: string; eventId: string; testo: string; ts: number }>> {
    const data = await this.post<{ search_categories?: { room_events?: { results?: Array<{ rank?: number; result: { room_id: string; event_id: string; origin_server_ts: number; content?: { body?: string } } }> } } }>(
      '/_matrix/client/v3/search?next_batch=',
      {
        search_categories: {
          room_events: {
            search_term: termine,
            keys: ['content.body'],
            limit,
          },
        },
      },
    );
    const risultati = data.search_categories?.room_events?.results || [];
    return risultati.map((r) => ({
      roomId: r.result.room_id,
      eventId: r.result.event_id,
      testo: r.result.content?.body || '',
      ts: r.result.origin_server_ts,
    }));
  }

  /* Sessioni/dispositivi dell'account: elenco, logout del dispositivo
   * corrente, logout di tutti, revoca di un dispositivo (UIAA password). */
  async listaDispositivi(): Promise<Dispositivo[]> {
    const data = await this.get<{ devices: Dispositivo[] }>('/_matrix/client/v3/devices');
    return data.devices || [];
  }

  async logout(): Promise<void> {
    await this.post('/_matrix/client/v3/logout', {});
  }

  async logoutTutti(): Promise<void> {
    await this.post('/_matrix/client/v3/logout/all', {});
  }

  async disconnettiDispositivo(deviceId: string, password: string): Promise<void> {
    await this.api('DELETE', `/_matrix/client/v3/devices/${encodeURIComponent(deviceId)}`, {
      auth: {
        type: 'm.login.password',
        identifier: { type: 'm.id.user', user: this.session.userId },
        password,
        user: this.session.userId,
      },
    });
  }

  /* Eventi di signaling per le chiamate WebRTC interne (convenzione Matrix
   * legacy: m.call.invite / answer / candidates / hangup viaggiano come eventi
   * nella room, cosi' la chiamata resta 1:1 dentro la chat senza server extra). */
  async inviaEventoCall(roomId: string, tipo: string, content: unknown): Promise<void> {
    const txnId = nextTxnId();
    await this.put(
      `/_matrix/client/v3/rooms/${encodeURIComponent(roomId)}/send/${encodeURIComponent(tipo)}/${txnId}`,
      content,
    );
  }

  async createRoom(opts: { name: string; topic?: string; parentId?: string | null; invitati?: string[] }): Promise<string> {
    const data = await this.post<{ room_id: string }>('/_matrix/client/v3/createRoom', {
      name: opts.name,
      topic: opts.topic || '',
      visibility: 'private',
      preset: 'private_chat',
      invite: (opts.invitati || [])
        .filter(Boolean)
        .filter((u) => completaMxid(u, this.session.userId) !== this.session.userId)
        .map((u) => completaMxid(u, this.session.userId)),
      initial_state: [],
    });
    if (opts.parentId) {
      await this.put(
        `/_matrix/client/v3/rooms/${encodeURIComponent(opts.parentId)}/state/m.space.child/${encodeURIComponent(data.room_id)}`,
        { via: [new URL(this.session.baseUrl).hostname], suggested: false },
      );
    }
    return data.room_id;
  }

  /* Tavolo (spazio privato) con poteri enterprise: il creatore e i moderatori
   * indicati a 100, membri a 0, invitare/kickare richiede 50 (solo chi compone
   * il tavolo porta gente dentro), creare chat di lavoro dentro e' permesso a
   * tutti i membri (m.space.child a 0). Gli invitati si passano gia' qui:
   * arrivano nell'atto della creazione. */
  async createTavolo(opts: {
    name: string;
    topic?: string;
    invitati?: string[];
    moderatori?: string[];
    /* 'bianco': trattativa con controparte esterna — l'evento di stato it.v6.tipo
     * viaggia con la creazione, cosi' la card ha il colore dedicato per tutti. */
    tipo?: string;
  }): Promise<string> {
    const users: Record<string, number> = { [this.session.userId]: 100 };
    for (const m of opts.moderatori || []) {
      const mxid = completaMxid(m, this.session.userId);
      if (mxid && mxid !== this.session.userId) users[mxid] = 100;
    }
    const data = await this.post<{ room_id: string }>('/_matrix/client/v3/createRoom', {
      name: opts.name,
      topic: opts.topic || '',
      visibility: 'private',
      preset: 'private_chat',
      room_version: '10',
      creation_content: { type: 'm.space' },
      initial_state:
        opts.tipo
          ? [{ type: 'it.v6.tipo', state_key: '', content: { tipo: opts.tipo } }]
          : [],
      invite: (opts.invitati || [])
        .filter(Boolean)
        .filter((u) => completaMxid(u, this.session.userId) !== this.session.userId)
        .map((u) => completaMxid(u, this.session.userId)),
      power_level_content_override: {
        users_default: 0,
        events_default: 0,
        state_default: 50,
        invite: 50,
        kick: 50,
        ban: 50,
        'm.space.child': 0,
        users,
      },
    });
    return data.room_id;
  }

  /* Debrief scritto a mano dall'agente (quando l'AI non è configurata):
   * stesso tipo di messaggio di quello del bot, così si stampano uguali. */
  async sendDebriefManuale(roomId: string, testo: string, versione: number): Promise<ChatMessage> {
    const txnId = nextTxnId();
    const data = await this.put<{ event_id: string }>(
      `/_matrix/client/v3/rooms/${encodeURIComponent(roomId)}/send/m.room.message/${txnId}`,
      { msgtype: 'it.v6.debrief', body: testo, versione, aggiornamento: versione > 1 },
    );
    return {
      id: data.event_id,
      roomId,
      sender: this.session.userId,
      body: testo,
      ts: Date.now(),
      tipo: 'debrief',
      versione,
      aggiornamento: versione > 1,
    };
  }

  async setPusher(subscriptionJson: string, gatewayUrl: string): Promise<void> {
    const pushkey = btoa(subscriptionJson);
    /* Il gateway puo' esigere un token: Synapse richiama la URL memorizzata
     * nel pusher cosi' com'e', quindi il token viaggia nella query. */
    const v6token = process.env.NEXT_PUBLIC_V6CHAT_GATEWAY_TOKEN || '';
    const query = v6token ? `?v6token=${encodeURIComponent(v6token)}` : '';
    await this.post('/_matrix/client/v3/pushers/set', {
      pushkey,
      kind: 'http',
      app_id: 'it.v6.chat.web',
      app_display_name: 'V6 Chat',
      device_display_name: 'V6 Chat Web',
      lang: 'it',
      data: { url: `${gatewayUrl}/_matrix/push/v1/notify${query}` },
      append: false,
    });
  }

  async deletePusher(subscriptionJson: string): Promise<void> {
    const pushkey = btoa(subscriptionJson);
    await this.post('/_matrix/client/v3/pushers/set', {
      pushkey,
      kind: null,
      app_id: 'it.v6.chat.web',
      app_display_name: 'V6 Chat',
      device_display_name: 'V6 Chat Web',
      lang: 'it',
      data: {},
      append: false,
    });
  }

  async initialSync(): Promise<void> {
    const data = await this.get<{ next_batch: string }>('/_matrix/client/v3/sync?timeout=0');
    this.syncSince = data.next_batch;
  }

  /* Long-poll con eventi effimeri: oltre alla timeline esporta typing e
   * ricevute di lettura (m.receipt), la materia prima di "sta scrivendo" e
   * "Visto". Il terzo callback e' opzionale: i vecchi usi restano validi. */
  async longPoll(
    onEvents: (events: TimelineEvent[]) => void,
    onDone: (err: Error | null) => void,
    onEphemeral?: (events: EventoEphemeral[]) => void,
  ): Promise<void> {
    if (!this.syncSince) {
      await this.initialSync();
    }
    try {
      const data = await this.get<{
        next_batch: string;
        rooms?: { join?: Record<string, { timeline?: { events?: TimelineEvent[] }; ephemeral?: { events?: Array<{ type: string; content: Record<string, unknown> }> } }> };
      }>(`/_matrix/client/v3/sync?timeout=30000&since=${encodeURIComponent(this.syncSince as string)}`);
      this.syncSince = data.next_batch;
      const out: TimelineEvent[] = [];
      const effimeri: EventoEphemeral[] = [];
      const join = data.rooms?.join || {};
      for (const [roomId, room] of Object.entries(join)) {
        for (const ev of room.timeline?.events || []) {
          out.push({ ...ev, room_id: roomId });
        }
        for (const ev of room.ephemeral?.events || []) {
          if (ev.type === 'm.typing') {
            effimeri.push({ roomId, typing: (ev.content.user_ids as string[]) || [] });
          } else if (ev.type === 'm.receipt') {
            const ricevute: Record<string, number> = {};
            for (const [eventId, perEvento] of Object.entries(ev.content)) {
              const letti = (perEvento as { 'm.read'?: Record<string, { ts?: number }> })['m.read'] || {};
              for (const [utente, meta] of Object.entries(letti)) {
                if (utente === this.session.userId) continue;
                ricevute[eventId] = Math.max(ricevute[eventId] || 0, meta.ts || 0);
              }
            }
            if (Object.keys(ricevute).length) effimeri.push({ roomId, ricevute });
          }
        }
      }
      onEvents(out);
      if (onEphemeral && effimeri.length) onEphemeral(effimeri);
      onDone(null);
    } catch (err) {
      onDone(err instanceof Error ? err : new Error('Sync error'));
    }
  }
}

export function localpart(userId: string): string {
  return (userId || '').split(':')[0].replace(/^@/, '').toLowerCase();
}

export function displayName(userId: string): string {
  const local = userId.split(':')[0] || userId;
  return local.replace(/^@/, '').replace(/[._-]/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
}

export function initials(userId: string): string {
  const name = displayName(userId);
  return name
    .split(' ')
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0].toUpperCase())
    .join('');
}

const AVATAR_COLORS = ['#dd6b20', '#c85a3a', '#1a2744', '#2b6cb0', '#2f855a', '#6b46c1', '#b7791f'];

export function avatarColor(userId: string): string {
  let hash = 0;
  for (let i = 0; i < userId.length; i++) {
    hash = (hash * 31 + userId.charCodeAt(i)) >>> 0;
  }
  return AVATAR_COLORS[hash % AVATAR_COLORS.length];
}

export function formatTime(ts: number): string {
  return new Date(ts).toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit' });
}

export function formatDay(ts: number): string {
  const d = new Date(ts);
  const today = new Date();
  const yesterday = new Date();
  yesterday.setDate(today.getDate() - 1);
  if (d.toDateString() === today.toDateString()) return 'Oggi';
  if (d.toDateString() === yesterday.toDateString()) return 'Ieri';
  return d.toLocaleDateString('it-IT', { day: '2-digit', month: 'long', year: 'numeric' });
}
