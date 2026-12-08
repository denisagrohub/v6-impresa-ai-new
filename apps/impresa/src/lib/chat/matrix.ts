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
   * di call avviata/terminata. Assente = messaggio normale. */
  tipo?: 'normale' | 'debrief' | 'call';
  versione?: number;
  aggiornamento?: boolean;
  /* Solo per tipo 'call': azione speciale del bot, es. 'promemoria-debrief'
   * (il bot scrive a fine+30min per ricordare il debrief della call). */
  azione?: string;
  /* File allegato (m.file/m.image/m.audio/m.video): url e' mxc://, il download
   * passa dal homeserver col token di sessione (media autenticato). */
  allegato?: { nome: string; url: string; mimetype: string; size: number; msgtype: string };
}

const MSGTYPE_ALLEGATI = ['m.file', 'm.image', 'm.audio', 'm.video'];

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
    url?: string;
    info?: { mimetype?: string; size?: number };
  };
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
        clearSession();
        if (typeof window !== 'undefined') window.location.reload();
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
    const events = await this.get<{ [key: string]: unknown[] }>(
      `/_matrix/client/v3/rooms/${encodeURIComponent(roomId)}/state`,
    );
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
      const content = (ev as { content?: { room_type?: string } }).content || {};
      info.isSpace = content.room_type === 'm.space';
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
      invite: [userId],
    });
    return data.room_id;
  }

  async getMessages(roomId: string, limit = 60): Promise<ChatMessage[]> {
    const data = await this.get<{ chunk?: unknown[] }>(
      `/_matrix/client/v3/rooms/${encodeURIComponent(roomId)}/messages?dir=b&limit=${limit}&filter=${encodeURIComponent('{"types":["m.room.message"]}')}`,
    );
    const chunk = data.chunk || [];
    return chunk
      .filter((ev) => {
        const content = (ev as { content?: { msgtype?: string } }).content || {};
        return (
          content.msgtype === 'm.text' ||
          content.msgtype === 'm.emote' ||
          content.msgtype === 'm.notice' ||
          content.msgtype === 'it.v6.debrief' ||
          content.msgtype === 'it.v6.call' ||
          MSGTYPE_ALLEGATI.includes(content.msgtype || '')
        );
      })
      .map((ev) => {
        const e = ev as {
          event_id: string;
          sender: string;
          origin_server_ts: number;
          content?: {
            body?: string;
            msgtype?: string;
            versione?: number;
            aggiornamento?: boolean;
            azione?: string;
            url?: string;
            info?: { mimetype?: string; size?: number };
          };
        };
        const msgtype = e.content?.msgtype || '';
        const tipo: ChatMessage['tipo'] =
          msgtype === 'it.v6.debrief' ? 'debrief' : msgtype === 'it.v6.call' ? 'call' : 'normale';
        const allegato = MSGTYPE_ALLEGATI.includes(msgtype) && e.content?.url
          ? {
              nome: e.content?.body || 'file',
              url: e.content.url,
              mimetype: e.content?.info?.mimetype || 'application/octet-stream',
              size: e.content?.info?.size || 0,
              msgtype,
            }
          : undefined;
        return {
          id: e.event_id,
          roomId,
          sender: e.sender,
          body: e.content?.body || '',
          ts: e.origin_server_ts,
          tipo,
          versione: e.content?.versione,
          aggiornamento: e.content?.aggiornamento,
          azione: e.content?.azione,
          allegato,
        };
      })
      .reverse();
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
    const senza = mxcUrl.replace(/^mxc:\/\//, '');
    const res = await fetch(`${this.session.baseUrl}/_matrix/client/v1/media/download/${senza}`, {
      headers: { Authorization: `Bearer ${this.session.accessToken}` },
    });
    if (!res.ok) throw new Error('Download non riuscito');
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = nome;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 5000);
  }

  async sendMessage(roomId: string, body: string): Promise<ChatMessage> {
    const txnId = nextTxnId();
    const data = await this.put<{ event_id: string }>(
      `/_matrix/client/v3/rooms/${encodeURIComponent(roomId)}/send/m.room.message/${txnId}`,
      { msgtype: 'm.text', body },
    );
    return {
      id: data.event_id,
      roomId,
      sender: this.session.userId,
      body,
      ts: Date.now(),
    };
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
      invite: (opts.invitati || []).filter(Boolean),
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
      if (m && m !== this.session.userId) users[m] = 100;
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
      invite: (opts.invitati || []).filter(Boolean),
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
    await this.post('/_matrix/client/v3/pushers/set', {
      pushkey,
      kind: 'http',
      app_id: 'it.v6.chat.web',
      app_display_name: 'V6 Chat',
      device_display_name: 'V6 Chat Web',
      lang: 'it',
      data: { url: `${gatewayUrl}/_matrix/push/v1/notify` },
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

  async longPoll(onEvents: (events: TimelineEvent[]) => void, onDone: (err: Error | null) => void): Promise<void> {
    if (!this.syncSince) {
      await this.initialSync();
    }
    try {
      const data = await this.get<{
        next_batch: string;
        rooms?: { join?: Record<string, { timeline?: { events?: TimelineEvent[] } }> };
      }>(`/_matrix/client/v3/sync?timeout=30000&since=${encodeURIComponent(this.syncSince as string)}`);
      this.syncSince = data.next_batch;
      const out: TimelineEvent[] = [];
      const join = data.rooms?.join || {};
      for (const [roomId, room] of Object.entries(join)) {
        for (const ev of room.timeline?.events || []) {
          out.push({ ...ev, room_id: roomId });
        }
      }
      onEvents(out);
      onDone(null);
    } catch (err) {
      onDone(err instanceof Error ? err : new Error('Sync error'));
    }
  }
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
