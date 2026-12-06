'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  V6ChatClient,
  avatarColor,
  clearSession,
  displayName,
  formatDay,
  formatTime,
  initials,
  type ChatMessage,
  type RoomInfo,
  type Session,
  type TimelineEvent,
} from '@/lib/chat/matrix';
import LoginScreen from './LoginScreen';
import { enablePush, keepGatewayAwake, pushConfigured } from '@/lib/chat/push';

interface Props {
  initialSession: Session | null;
}

type ViewMode =
  | { kind: 'loading' }
  | { kind: 'tavoli'; spaceId: string | null }
  | { kind: 'chat'; roomId: string };

export default function ChatApp({ initialSession }: Props) {
  const [session, setSession] = useState<Session | null>(initialSession);
  const [rooms, setRooms] = useState<Record<string, RoomInfo>>({});
  const [view, setView] = useState<ViewMode>({ kind: 'loading' });
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [messagesLoading, setMessagesLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [pushState, setPushState] = useState<'off' | 'on' | 'blocked' | 'na'>('off');
  const clientRef = useRef<V6ChatClient | null>(null);
  const openRoomRef = useRef<string | null>(null);
  const bottomRef = useRef<HTMLDivElement | null>(null);

  openRoomRef.current = view.kind === 'chat' ? view.roomId : null;

  const refreshRoomInfo = useCallback(async (roomId: string) => {
    if (!clientRef.current) return;
    try {
      const info = await clientRef.current.getRoomInfo(roomId);
      setRooms((prev) => ({ ...prev, [roomId]: info }));
    } catch {
      setRooms((prev) => ({
        ...prev,
        [roomId]: prev[roomId] || {
          id: roomId,
          name: roomId,
          topic: '',
          isSpace: false,
          parentId: null,
          childIds: [],
          memberCount: 0,
          lastActivity: Date.now(),
          encrypted: false,
        },
      }));
    }
  }, []);

  useEffect(() => {
    if (!session) return;
    const client = new V6ChatClient(session);
    clientRef.current = client;

    let cancelled = false;

    async function boot() {
      try {
        const joined = await client.getJoinedRooms();
        const infos = await Promise.all(joined.map((id) => client.getRoomInfo(id)));
        if (cancelled) return;
        const map: Record<string, RoomInfo> = {};
        for (const info of infos) map[info.id] = info;
        setRooms(map);
        setView({ kind: 'tavoli', spaceId: null });
        const hashRoom = typeof window !== 'undefined' ? window.location.hash.match(/^#room=(.+)$/) : null;
        if (hashRoom && joined.includes(decodeURIComponent(hashRoom[1]))) {
          setView({ kind: 'chat', roomId: decodeURIComponent(hashRoom[1]) });
        }
        await client.initialSync();
      } catch (err) {
        if (!cancelled) setError(err instanceof Error ? err.message : 'Errore di caricamento');
      }

      const loop = async () => {
        if (cancelled) return;
        await client.longPoll(
          (events: TimelineEvent[]) => {
            for (const ev of events) {
              if (!ev.room_id) continue;
              if (ev.type === 'm.room.message' && ev.event_id) {
                if (openRoomRef.current === ev.room_id) {
                  setMessages((prev) => {
                    if (prev.some((m) => m.id === ev.event_id)) return prev;
                    return [
                      ...prev,
                      {
                        id: ev.event_id as string,
                        roomId: ev.room_id as string,
                        sender: ev.sender || '',
                        body: ev.content?.body || '',
                        ts: ev.origin_server_ts || Date.now(),
                      },
                    ];
                  });
                }
                setRooms((prev) => {
                  const room = prev[ev.room_id as string];
                  if (!room) return prev;
                  return { ...prev, [room.id]: { ...room, lastActivity: ev.origin_server_ts || Date.now() } };
                });
              } else if (['m.room.name', 'm.room.topic', 'm.space.child', 'm.room.member', 'm.room.create'].includes(ev.type)) {
                refreshRoomInfo(ev.room_id);
              }
            }
          },
          () => {
            if (!cancelled) setTimeout(loop, 150);
          },
        );
      };
      loop();
    }

    boot();
    return () => {
      cancelled = true;
    };
  }, [session, refreshRoomInfo]);

  const openRoom = useCallback(async (roomId: string) => {
    if (!clientRef.current) return;
    setSidebarOpen(false);
    setView({ kind: 'chat', roomId });
    setMessages([]);
    setMessagesLoading(true);
    try {
      const history = await clientRef.current.getMessages(roomId);
      setMessages(history);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Errore nel caricamento dei messaggi');
    } finally {
      setMessagesLoading(false);
    }
  }, []);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages]);

  const tavoli = useMemo(
    () => Object.values(rooms).filter((r) => r.isSpace).sort((a, b) => a.name.localeCompare(b.name)),
    [rooms],
  );
  const roomsOfCurrentSpace = useMemo(() => {
    if (view.kind !== 'tavoli' || !view.spaceId) return [];
    const space = rooms[view.spaceId];
    if (!space) return [];
    return space.childIds
      .map((id) => rooms[id])
      .filter(Boolean)
      .sort((a, b) => b.lastActivity - a.lastActivity);
  }, [view, rooms]);
  const standaloneRooms = useMemo(() => {
    const inSpaces = new Set(tavoli.flatMap((t) => t.childIds).concat(tavoli.map((t) => t.id)));
    return Object.values(rooms)
      .filter((r) => !inSpaces.has(r.id))
      .sort((a, b) => b.lastActivity - a.lastActivity);
  }, [rooms, tavoli]);
  const currentRoom = view.kind === 'chat' ? rooms[view.roomId] : null;

  async function handleSend(body: string) {
    if (view.kind !== 'chat' || !clientRef.current || !body.trim()) return;
    keepGatewayAwake();
    const roomId = view.roomId;
    const pending: ChatMessage = {
      id: `pending-${Date.now()}`,
      roomId,
      sender: clientRef.current.userId,
      body,
      ts: Date.now(),
      pending: true,
    };
    setMessages((prev) => [...prev, pending]);
    try {
      const sent = await clientRef.current.sendMessage(roomId, body);
      setMessages((prev) => prev.map((m) => (m.id === pending.id ? sent : m)));
    } catch (err) {
      setMessages((prev) => prev.filter((m) => m.id !== pending.id));
      setError(err instanceof Error ? err.message : 'Invio non riuscito');
    }
  }

  async function handleCreateChatInSpace(spaceId: string) {
    if (!clientRef.current) return;
    const name = window.prompt('Nome della nuova chat di lavoro (es. accessondata room):');
    if (!name) return;
    try {
      const roomId = await clientRef.current.createRoom({ name, parentId: spaceId });
      await refreshRoomInfo(roomId);
      await refreshRoomInfo(spaceId);
      setView({ kind: 'chat', roomId });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Creazione non riuscita');
    }
  }

  function handleLogout() {
    clearSession();
    setSession(null);
    setRooms({});
    setView({ kind: 'loading' });
  }

  useEffect(() => {
    if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
      navigator.serviceWorker.register('/chat/sw.js').catch(() => undefined);
      if ('PushManager' in window && 'Notification' in window) {
        setPushState(Notification.permission === 'granted' ? 'on' : 'off');
      } else {
        setPushState('na');
      }
    }
  }, []);

  useEffect(() => {
    if (!session || !pushConfigured()) return;
    keepGatewayAwake();
    const interval = window.setInterval(keepGatewayAwake, 10 * 60 * 1000);
    const onVisible = () => {
      if (document.visibilityState === 'visible') keepGatewayAwake();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.clearInterval(interval);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [session]);

  async function handleEnablePush() {
    if (!clientRef.current) return;
    const result = await enablePush((subscriptionJson, gatewayUrl) =>
      clientRef.current!.setPusher(subscriptionJson, gatewayUrl),
    );
    setPushState(result === 'granted' ? 'on' : result === 'denied' ? 'blocked' : 'na');
  }

  if (!session) {
    return <LoginScreen onLoggedIn={setSession} />;
  }

  return (
    <div className="flex h-screen overflow-hidden">
      <Sidebar
        tavoli={tavoli}
        standaloneRooms={standaloneRooms}
        activeRoomId={view.kind === 'chat' ? view.roomId : null}
        userId={session.userId}
        pushState={pushState}
        pushAvailable={pushConfigured()}
        onEnablePush={handleEnablePush}
        open={sidebarOpen}
        onClose={() => setSidebarOpen(false)}
        onOpenRoom={openRoom}
        onOpenTavolo={(spaceId) => {
          setSidebarOpen(false);
          setView({ kind: 'tavoli', spaceId });
        }}
        onLogout={handleLogout}
      />

      <main className="flex min-w-0 flex-1 flex-col">
        {view.kind === 'loading' && (
          <div className="flex flex-1 items-center justify-center text-brand-muted">Caricamento V6 Chat…</div>
        )}

        {view.kind === 'tavoli' && (
          <TavoliView
            space={view.spaceId ? rooms[view.spaceId] : null}
            tavoli={tavoli}
            roomsOfSpace={roomsOfCurrentSpace}
            onOpenRoom={openRoom}
            onOpenTavolo={(id) => setView({ kind: 'tavoli', spaceId: id || null })}
            onCreateChat={() => view.spaceId && handleCreateChatInSpace(view.spaceId)}
          />
        )}

        {view.kind === 'chat' && currentRoom && (
          <ChatView
            room={currentRoom}
            messages={messages}
            loading={messagesLoading}
            currentUserId={session.userId}
            bottomRef={bottomRef}
            onOpenSidebar={() => setSidebarOpen(true)}
            onSend={handleSend}
          />
        )}

        {view.kind === 'chat' && !currentRoom && (
          <div className="flex flex-1 items-center justify-center text-brand-muted">Chat non disponibile</div>
        )}

        {error && (
          <div className="pointer-events-none fixed bottom-4 left-1/2 z-50 -translate-x-1/2">
            <div className="pointer-events-auto flex items-center gap-3 rounded-lg bg-brand-navy px-4 py-3 text-sm text-white shadow-hover">
              <span>{error}</span>
              <button onClick={() => setError(null)} className="font-semibold text-brand-orangeSoft">
                Chiudi
              </button>
            </div>
          </div>
        )}
      </main>
    </div>
  );
}

function Avatar({ userId, size = 'md' }: { userId: string; size?: 'sm' | 'md' }) {
  const dims = size === 'sm' ? 'h-6 w-6 text-[10px]' : 'h-9 w-9 text-xs';
  return (
    <div
      className={`flex shrink-0 items-center justify-center rounded-full font-bold text-white ${dims}`}
      style={{ backgroundColor: avatarColor(userId) }}
    >
      {initials(userId)}
    </div>
  );
}

interface SidebarProps {
  tavoli: RoomInfo[];
  standaloneRooms: RoomInfo[];
  activeRoomId: string | null;
  userId: string;
  pushState: 'off' | 'on' | 'blocked' | 'na';
  pushAvailable: boolean;
  onEnablePush: () => void;
  open: boolean;
  onClose: () => void;
  onOpenRoom: (id: string) => void;
  onOpenTavolo: (id: string) => void;
  onLogout: () => void;
}

function Sidebar({
  tavoli,
  standaloneRooms,
  activeRoomId,
  userId,
  pushState,
  pushAvailable,
  onEnablePush,
  open,
  onClose,
  onOpenRoom,
  onOpenTavolo,
  onLogout,
}: SidebarProps) {
  return (
    <>
      {open && <div className="fixed inset-0 z-30 bg-black/40 lg:hidden" onClick={onClose} />}
      <aside
        className={`fixed inset-y-0 left-0 z-40 flex w-72 flex-col bg-brand-navy transition-transform lg:static lg:translate-x-0 ${
          open ? 'translate-x-0' : '-translate-x-full'
        }`}
      >
        <div className="flex items-center gap-3 border-b border-white/10 px-5 py-4">
          <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-brand-orange">
            <svg viewBox="0 0 24 24" className="h-5 w-5 text-white" fill="none" stroke="currentColor" strokeWidth="2">
              <path strokeLinecap="round" strokeLinejoin="round" d="M8 12h.01M12 12h.01M16 12h.01M21 12c0 4.418-4.03 8-9 8a9.86 9.86 0 01-4.255-.949L3 20l1.395-3.72C3.512 15.042 3 13.574 3 12c0-4.418 4.03-8 9-8s9 3.582 9 8z" />
            </svg>
          </div>
          <div>
            <div className="text-base font-bold leading-tight text-white">V6 Chat</div>
            <div className="text-[11px] leading-tight text-white/50">Gruppo V6 · Area riservata</div>
          </div>
        </div>

        <nav className="scrollbar-thin flex-1 overflow-y-auto px-3 py-4">
          <div className="px-2 pb-2 text-[11px] font-semibold uppercase tracking-wider text-white/40">Tavoli</div>
          {tavoli.length === 0 && (
            <div className="px-2 pb-3 text-xs text-white/40">
              Nessun tavolo: chiedi all&apos;amministratore l&apos;invito.
            </div>
          )}
          {tavoli.map((t) => (
            <button
              key={t.id}
              onClick={() => onOpenTavolo(t.id)}
              className="mb-0.5 flex w-full items-center gap-3 rounded-lg px-2.5 py-2.5 text-left text-sm text-white/80 transition hover:bg-white/10"
            >
              <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-white/10 text-xs font-bold text-brand-orangeSoft">
                {initials(`tavolo:${t.name}`)}
              </span>
              <span className="min-w-0">
                <span className="block truncate font-medium text-white">{t.name}</span>
                <span className="block text-[11px] text-white/40">{t.memberCount} membri</span>
              </span>
            </button>
          ))}

          {standaloneRooms.length > 0 && (
            <>
              <div className="px-2 pb-2 pt-4 text-[11px] font-semibold uppercase tracking-wider text-white/40">
                Chat dirette
              </div>
              {standaloneRooms.map((r) => (
                <button
                  key={r.id}
                  onClick={() => onOpenRoom(r.id)}
                  className={`mb-0.5 flex w-full items-center gap-3 rounded-lg px-2.5 py-2.5 text-left text-sm transition hover:bg-white/10 ${
                    activeRoomId === r.id ? 'bg-white/10 text-white' : 'text-white/80'
                  }`}
                >
                  <Avatar userId={r.id} size="sm" />
                  <span className="truncate font-medium text-white">{r.name}</span>
                </button>
              ))}
            </>
          )}
        </nav>

        {pushAvailable && pushState === 'off' && (
          <div className="px-4 pb-3">
            <button
              onClick={onEnablePush}
              className="w-full rounded-lg border border-brand-orange/50 bg-brand-orange/10 px-3 py-2.5 text-left text-xs text-white/80 transition hover:bg-brand-orange/20"
            >
              <span className="block font-semibold text-brand-orangeSoft">Attiva le notifiche</span>
              Ricevi i messaggi dei tavoli anche a app chiusa
            </button>
          </div>
        )}
        {pushAvailable && pushState === 'blocked' && (
          <div className="px-4 pb-3 text-[11px] leading-snug text-white/40">
            Notifiche bloccate dal browser: sbloccale dalle impostazioni del sito per ricevere i messaggi.
          </div>
        )}

        <div className="border-t border-white/10 px-4 py-3">
          <div className="flex items-center gap-3">
            <Avatar userId={userId} />
            <div className="min-w-0 flex-1">
              <div className="truncate text-sm font-medium text-white">{displayName(userId)}</div>
              <div className="truncate text-[11px] text-white/40">{userId}</div>
            </div>
            <button
              onClick={onLogout}
              title="Esci"
              className="rounded-lg p-2 text-white/50 transition hover:bg-white/10 hover:text-white"
            >
              <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="2">
                <path strokeLinecap="round" strokeLinejoin="round" d="M17 16l4-4m0 0l-4-4m4 4H7m6 4v1a3 3 0 01-3 3H6a3 3 0 01-3-3V7a3 3 0 013-3h4a3 3 0 013 3v1" />
              </svg>
            </button>
          </div>
        </div>
      </aside>
    </>
  );
}

interface TavoliViewProps {
  space: RoomInfo | null;
  tavoli: RoomInfo[];
  roomsOfSpace: RoomInfo[];
  onOpenRoom: (id: string) => void;
  onOpenTavolo: (id: string | null) => void;
  onCreateChat: () => void;
}

function TavoliView({ space, tavoli, roomsOfSpace, onOpenRoom, onOpenTavolo, onCreateChat }: TavoliViewProps) {
  if (!space) {
    return (
      <div className="flex-1 overflow-y-auto p-6">
        <h2 className="text-xl font-bold text-brand-navy">I tuoi tavoli</h2>
        <p className="mt-1 text-sm text-brand-muted">
          Ogni tavolo è un&apos;area di lavoro privata. Entra per vedere le chat di lavoro.
        </p>
        {tavoli.length === 0 ? (
          <div className="card-surface mt-8 p-8 text-center">
            <p className="text-sm text-brand-muted">
              Non fai ancora parte di nessun tavolo. L&apos;amministratore ti inserirà: appena succede, il tavolo apparirà qui.
            </p>
          </div>
        ) : (
          <div className="mt-6 grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
            {tavoli.map((t) => (
              <button
                key={t.id}
                onClick={() => onOpenTavolo(t.id)}
                className="card-surface p-5 text-left transition hover:shadow-hover"
              >
                <div className="flex items-center gap-3">
                  <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-brand-navy text-sm font-bold text-brand-orangeSoft">
                    {initials(`tavolo:${t.name}`)}
                  </div>
                  <div className="min-w-0">
                    <div className="truncate font-semibold text-brand-navy">{t.name}</div>
                    <div className="text-xs text-brand-muted">{t.memberCount} membri</div>
                  </div>
                </div>
                {t.topic && <p className="mt-3 line-clamp-2 text-sm text-brand-muted">{t.topic}</p>}
              </button>
            ))}
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="flex-1 overflow-y-auto p-6">
      <button onClick={() => onOpenTavolo(null)} className="btn-ghost mb-2 -ml-3 px-2">
        ← Tutti i tavoli
      </button>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-xl font-bold text-brand-navy">{space.name}</h2>
          {space.topic && <p className="mt-0.5 text-sm text-brand-muted">{space.topic}</p>}
        </div>
        <button onClick={onCreateChat} className="btn-primary">
          <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2">
            <path strokeLinecap="round" strokeLinejoin="round" d="M12 4v16m8-8H4" />
          </svg>
          Nuova chat di lavoro
        </button>
      </div>

      <div className="mt-6 space-y-3">
        {roomsOfSpace.length === 0 && (
          <div className="card-surface p-8 text-center text-sm text-brand-muted">
            Nessuna chat di lavoro in questo tavolo. Creane una con il bottone qui sopra: il titolo è il lavoro che state per
            fare.
          </div>
        )}
        {roomsOfSpace.map((r) => (
          <button
            key={r.id}
            onClick={() => onOpenRoom(r.id)}
            className="card-surface flex w-full items-center gap-4 p-4 text-left transition hover:shadow-hover"
          >
            <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-brand-orange/10">
              <svg viewBox="0 0 24 24" className="h-5 w-5 text-brand-orange" fill="none" stroke="currentColor" strokeWidth="2">
                <path strokeLinecap="round" strokeLinejoin="round" d="M8 12h.01M12 12h.01M16 12h.01M21 12c0 4.418-4.03 8-9 8a9.86 9.86 0 01-4.255-.949L3 20l1.395-3.72C3.512 15.042 3 13.574 3 12c0-4.418 4.03-8 9-8s9 3.582 9 8z" />
              </svg>
            </div>
            <div className="min-w-0 flex-1">
              <div className="truncate font-semibold text-brand-navy">{r.name}</div>
              <div className="truncate text-xs text-brand-muted">{r.topic || 'Chat di lavoro'}</div>
            </div>
            <div className="text-right text-xs text-brand-muted">
              <div>{r.memberCount} membri</div>
            </div>
          </button>
        ))}
      </div>
    </div>
  );
}

interface ChatViewProps {
  room: RoomInfo;
  messages: ChatMessage[];
  loading: boolean;
  currentUserId: string;
  bottomRef: React.RefObject<HTMLDivElement | null>;
  onOpenSidebar: () => void;
  onSend: (body: string) => Promise<void>;
}

function ChatView({ room, messages, loading, currentUserId, bottomRef, onOpenSidebar, onSend }: ChatViewProps) {
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);

  async function send() {
    if (!draft.trim() || sending) return;
    const body = draft;
    setDraft('');
    setSending(true);
    await onSend(body);
    setSending(false);
  }

  let lastDay = '';

  return (
    <div className="flex h-full flex-col">
      <header className="flex items-center gap-3 border-b border-brand-border bg-brand-card px-4 py-3">
        <button onClick={onOpenSidebar} className="btn-ghost -ml-2 p-2 lg:hidden" title="Tavoli">
          <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="2">
            <path strokeLinecap="round" strokeLinejoin="round" d="M4 6h16M4 12h16M4 18h16" />
          </svg>
        </button>
        <div className="min-w-0 flex-1">
          <h1 className="truncate text-base font-bold text-brand-navy">{room.name}</h1>
          <p className="truncate text-xs text-brand-muted">
            {room.memberCount} partecipanti{room.topic ? ` · ${room.topic}` : ''}
          </p>
        </div>
        {room.encrypted && (
          <span className="rounded-full bg-amber-100 px-2.5 py-1 text-[11px] font-medium text-amber-700">Cifrata</span>
        )}
      </header>

      <div className="scrollbar-thin flex-1 space-y-1 overflow-y-auto bg-brand-sand px-4 py-4">
        {loading && <div className="py-8 text-center text-sm text-brand-muted">Caricamento conversazione…</div>}
        {!loading && messages.length === 0 && (
          <div className="py-12 text-center text-sm text-brand-muted">
            Nessun messaggio. Scrivi il primo: qui si costruisce il lavoro.
          </div>
        )}
        {messages.map((m, i) => {
          const prev = messages[i - 1];
          const day = formatDay(m.ts);
          const showDay = day !== lastDay;
          lastDay = day;
          const mine = m.sender === currentUserId;
          const grouped = prev && prev.sender === m.sender && m.ts - prev.ts < 5 * 60 * 1000 && !showDay;
          return (
            <div key={m.id}>
              {showDay && (
                <div className="my-4 flex items-center gap-3">
                  <div className="h-px flex-1 bg-brand-border" />
                  <span className="text-[11px] font-medium text-brand-muted">{day}</span>
                  <div className="h-px flex-1 bg-brand-border" />
                </div>
              )}
              <div className={`flex items-end gap-2 ${mine ? 'justify-end' : 'justify-start'}`}>
                {!mine && !grouped && <Avatar userId={m.sender} size="sm" />}
                {!mine && grouped && <div className="w-6" />}
                <div
                  className={`max-w-[78%] rounded-2xl px-3.5 py-2 text-sm sm:max-w-[65%] ${
                    mine ? 'rounded-br-md bg-brand-orange text-white' : 'rounded-bl-md bg-brand-card text-brand-text shadow-panel'
                  } ${m.pending ? 'opacity-60' : ''}`}
                >
                  {!mine && !grouped && (
                    <div className="mb-0.5 text-[11px] font-semibold text-brand-terracotta">{displayName(m.sender)}</div>
                  )}
                  <p className="whitespace-pre-wrap break-words leading-snug">{m.body}</p>
                  <div className={`mt-0.5 text-right text-[10px] ${mine ? 'text-white/70' : 'text-brand-muted'}`}>
                    {formatTime(m.ts)}
                    {m.pending && ' · invio…'}
                  </div>
                </div>
              </div>
            </div>
          );
        })}
        <div ref={bottomRef} />
      </div>

      <form
        onSubmit={(e) => {
          e.preventDefault();
          void send();
        }}
        className="flex items-end gap-2 border-t border-brand-border bg-brand-card px-4 py-3"
      >
        <textarea
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              void send();
            }
          }}
          rows={1}
          placeholder={`Scrivi in ${room.name}…`}
          className="input-field max-h-32 flex-1 resize-none"
        />
        <button type="submit" className="btn-primary px-3.5" disabled={!draft.trim() || sending} title="Invia">
          <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="2">
            <path strokeLinecap="round" strokeLinejoin="round" d="M12 19l9 2-9-18-9 18 9-2zm0 0v-8" />
          </svg>
        </button>
      </form>
    </div>
  );
}
