'use client';

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from 'react';
import { conferma } from './Conferma';
import {
  V6ChatClient,
  avatarColor,
  clearSession,
  displayName,
  loadSession,
  formatDay,
  formatTime,
  initials,
  localpart,
  type ChatMessage,
  type Dispositivo,
  type RoomInfo,
  type Session,
  type StatoPresenza,
  type TimelineEvent,
} from '@/lib/chat/matrix';
import LoginScreen from './LoginScreen';
import {
  chiediImpronta,
  improntaDisponibile,
  improntaSalvata,
  registraImpronta,
  rimuoviImpronta,
} from '@/lib/chat/biometria';
import QRCode from 'qrcode';
import { enablePush, keepGatewayAwake } from '@/lib/chat/push';
import {
  attivaAudio,
  IMPOSTAZIONI_DEFAULT,
  Impostazioni,
  leggiImpostazioni,
  notificaDesktop,
  salvaImpostazioni,
  suonaNotifica,
  suonaTono,
  TONI,
} from '@/lib/chat/impostazioni';
import {
  assegnaRuolo,
  attivaPushV6,
  chiSono,
  creaAgente,
  creaUtenteEsterno,
  debriefEmailV6,
  debriefGuidatoV6,
  disattivaPushV6,
  eliminaPerTutti,
  statoPushV6,
  esportaChatPdf,
  etichettaRuolo,
  firmaAllegatoConSign,
  firmaDebriefConSign,
  generaPassword,
  leggiAudit,
  leggiKpi,
  linkCalendario,
  listaCallV6,
  preparaDebrief,
  chiediAiuto,
  richiediRiassunto,
  statoFirmaChat,
  verificaAziendaFirma,
  avviaCollegamentoGoogle,
  statoGoogle,
  scollegaGoogleAccount,
  programmaCall,
  programmaMessaggio,
  ruoliAssegnabili,
  salvaAiReparto,
  scaricaDebriefPdf,
  type CallV6,
  type ChiSono,
  type Contatto,
  type KpiAzienda,
  type KpiPersona,
  type ProviderAi,
  type Ruolo,
  type UtenteOrganizzazione,
  type VoceAudit,
} from '@/lib/chat/ruoli';
import { GestoreChiamata, type StatoChiamata } from '@/lib/chat/chiamata';
import {
  formattaUltimoAccesso,
  nomeUtenteDaContatto,
  rubricaDisponibile,
  scegliContattoTelefono,
  testoCredenziali,
  type ContattoTelefono,
} from '@/lib/chat/rubrica';

interface Props {
  initialSession: Session | null;
}

type ViewMode =
  | { kind: 'loading' }
  | { kind: 'tavoli'; spaceId: string | null }
  | { kind: 'rubrica' }
  | { kind: 'profilo-utente'; userId: string }
  | { kind: 'calendario' }
  | { kind: 'kpi' }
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
  /* Push a app chiusa: chiave VAPID e gateway le pubblica l'API (non piu' le
   * env del frontend); pushDisponibile dice se il server e' configurato. */
  const [pushDisponibile, setPushDisponibile] = useState(false);
  const [pushGateway, setPushGateway] = useState('');
  const [chi, setChi] = useState<ChiSono | null>(null);
  const [presenze, setPresenze] = useState<Record<string, StatoPresenza | null>>({});
  const [chiamata, setChiamata] = useState<StatoChiamata | null>(null);
  const [adesso, setAdesso] = useState(Date.now());
  const [programmaCallOpen, setProgrammaCallOpen] = useState(false);
  const [gateCall, setGateCall] = useState<string | null>(null);
  const [debriefManuale, setDebriefManuale] = useState<string | null>(null);
  const [debriefInCorso, setDebriefInCorso] = useState(false);
  /* Debrief guidato: interruista in corso, dialog email di riepilogo e
   * dialog di correzione (riprende le risposte e pubblica una nuova versione). */
  const [guidatoInCorso, setGuidatoInCorso] = useState(false);
  const [emailDebrief, setEmailDebrief] = useState<string | null>(null);
  const [modificaDebrief, setModificaDebrief] = useState<string | null>(null);
  const [nuovoTavolo, setNuovoTavolo] = useState(false);
  const [nuovaChatSpaceId, setNuovaChatSpaceId] = useState<string | null>(null);
  /* Archivio chat (account_data Matrix) + conferma eliminazione PWA-safe. */
  const [archivio, setArchivio] = useState<string[]>([]);
  const [eliminaChatId, setEliminaChatId] = useState<string | null>(null);
  const [nuovoGruppo, setNuovoGruppo] = useState(false);
  /* Lot A-E: fissati, inoltra, sondaggi, riassunto AI, profilo. */
  const [fissati, setFissati] = useState<string[]>([]);
  const [inoltraMsg, setInoltraMsg] = useState<ChatMessage | null>(null);
  const [sondaggioAperto, setSondaggioAperto] = useState(false);
  const [riassuntoInCorso, setRiassuntoInCorso] = useState(false);
  const [riservatoRichiesta, setRiservatoRichiesta] = useState<ChatMessage | null>(null);
  const [profiloAperto, setProfiloAperto] = useState(false);
  const [profilo, setProfilo] = useState<{ nome?: string; avatarUrl?: string }>({});
  /* G1: stato del collegamento Calendario Google (per la sezione Impostazioni). */
  const [google, setGoogle] = useState<{ connesso: boolean; email: string }>({ connesso: false, email: '' });
  const [googleOccupato, setGoogleOccupato] = useState(false);
  /* Lotto F: impostazioni personali (tono notifica, vibrazione, silenzio
   * notturno). Il ref serve perche' il long-poll chiude sul primo render. */
  const [impostazioni, setImpostazioni] = useState<Impostazioni>(IMPOSTAZIONI_DEFAULT);
  const [impostazioniOpen, setImpostazioniOpen] = useState(false);
  const impostazioniRef = useRef(impostazioni);
  impostazioniRef.current = impostazioni;
  const [organizzazione, setOrganizzazione] = useState(false);
  /* Potere di firma V6 Sign: lo dice il server (gate di fatturazione);
   * null = non ancora letto, il pulsante resta visibile e il server decide. */
  const [firmaAbilitata, setFirmaAbilitata] = useState<boolean | null>(null);
  const [dispositiviOpen, setDispositiviOpen] = useState(false);
  const [ricerca, setRicerca] = useState(false);
  const [qrInvito, setQrInvito] = useState<{ utente: string; password: string } | null>(null);
  /* "Sta scrivendo..." e "Visto": alimentati dagli eventi effimeri del sync. */
  const [staScrivendo, setStaScrivendo] = useState<Record<string, { utenti: string[]; ts: number }>>({});
  const [letture, setLetture] = useState<Record<string, Record<string, number>>>({});
  /* Serratura con impronta: attiva = credenziale registrata su questo
   * dispositivo, blocco = l'app aspetta il dito prima di mostrare la chat. */
  const [improntaAttiva, setImprontaAttiva] = useState(false);
  const [bloccoImpronta, setBloccoImpronta] = useState(false);
  const [improntaNegata, setImprontaNegata] = useState(false);
  const clientRef = useRef<V6ChatClient | null>(null);
  const gestoreChiamataRef = useRef<GestoreChiamata | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const openRoomRef = useRef<string | null>(null);
  const bottomRef = useRef<HTMLDivElement | null>(null);
  const typingRef = useRef<{ roomId: string | null; at: number }>({ roomId: null, at: 0 });
  const ricevutaRef = useRef<{ roomId: string; eventId: string } | null>(null);

  /* Login al rientro: la pagina passa initialSession dal server, che non ha
   * accesso a localStorage e arriva quindi sempre null. Al primo mount nel
   * browser rilegge la sessione salvata: chi rientra nella PWA resta
   * loggato invece di ritrovarsi la schermata di login. Se ha attivato
   * l'impronta, prima di entrare l'app chiede il dito (serratura locale). */
  useEffect(() => {
    if (initialSession) return;
    const salvata = loadSession();
    if (!salvata) return;
    setSession(salvata);
    let cancellato = false;
    (async () => {
      if (!improntaSalvata()) return;
      setImprontaAttiva(true);
      if (await improntaDisponibile()) {
        if (!cancellato) setBloccoImpronta(true);
      } else {
        rimuoviImpronta();
        if (!cancellato) setImprontaAttiva(false);
      }
    })();
    return () => {
      cancellato = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /* Potere di firma V6 Sign: letto una volta per sessione (il gate è lato
   * server; qui si decide solo se mostrarlo). */
  useEffect(() => {
    if (!session) return;
    let vivo = true;
    statoFirmaChat(session.accessToken).then((res) => {
      if (vivo && res.ok) setFirmaAbilitata(!!res.abilitato);
    }).catch(() => null);
    return () => {
      vivo = false;
    };
  }, [session]);

  /* Durata della chiamata in corso (pill rossa, tick al secondo). */
  useEffect(() => {
    if (chiamata?.stato !== 'attiva') return;
    setAdesso(Date.now());
    const interval = window.setInterval(() => setAdesso(Date.now()), 1000);
    return () => window.clearInterval(interval);
  }, [chiamata?.stato]);

  const durataChiamata =
    chiamata?.stato === 'attiva' && chiamata.iniziataAlle
      ? Math.max(0, Math.floor((adesso - chiamata.iniziataAlle) / 1000))
      : null;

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

    /* Sblocca l'audio al primo tocco (autoplay policy: le PWA partono con
     * l'AudioContext sospeso, senza questo i primi messaggi sono muti). */
    const sblocca = () => attivaAudio();
    window.addEventListener('pointerdown', sblocca, { once: true });

    /* Livello dell'utente (admin/chief/agente): se il server non risponde
     * resta null = nessun privilegio, l'uso normale della chat non si tocca. */
    void chiSono(session.accessToken).then((c) => {
      if (!cancelled) setChi(c);
    });

    let cancelled = false;

    /* Gestore chiamate WebRTC 1:1: il signaling viaggia negli eventi Matrix
     * della room, creato prima del boot cosi' il long-poll non perde eventi
     * m.call.* che arrivano mentre sync iniziale gira. */
    gestoreChiamataRef.current = new GestoreChiamata({
      invia: (roomId, tipo, content) => client.inviaEventoCall(roomId, tipo, content),
      onCambia: (stato) => setChiamata(stato),
      onFlussoRemoto: (flusso) => {
        if (audioRef.current) audioRef.current.srcObject = flusso;
      },
      onFine: (roomId) => {
        setGateCall(roomId);
        void ricaricaMessaggi(roomId);
      },
      mioId: client.userId,
    });

    async function boot() {
      try {
        const joined = await client.getJoinedRooms();
        const infos = await Promise.all(joined.map((id) => client.getRoomInfo(id)));
        if (cancelled) return;
        const map: Record<string, RoomInfo> = {};
        for (const info of infos) {
          /* Stanze purgate (residui di vecchi test): fuori dall'elenco. */
          if (!info.fantasma) map[info.id] = info;
        }
        setRooms(map);
        setArchivio(await client.leggiArchivio());
        client.profiloDi(client.userId).then((p) => {
          if (!cancelled) setProfilo(p);
        });
        statoGoogle(client.accessToken).then((s) => {
          if (!cancelled && s.ok) setGoogle({ connesso: !!s.connesso, email: s.email || '' });
        });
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
              /* Modifica di un messaggio (m.replace): il testo nuovo vince. */
              if (ev.type === 'm.room.message' && ev.content?.['m.relates_to']?.rel_type === 'm.replace') {
                const obiettivo = ev.content['m.relates_to'].event_id || '';
                if (obiettivo && openRoomRef.current === ev.room_id) {
                  setMessages((prev) =>
                    prev.map((m) =>
                      m.id === obiettivo
                        ? { ...m, body: ev.content?.['m.new_content']?.body || m.body, modificato: true }
                        : m,
                    ),
                  );
                }
                continue;
              }
              if (ev.type === 'm.reaction' && ev.event_id) {
                const obiettivo = ev.content?.['m.relates_to']?.event_id || '';
                const chiave = ev.content?.['m.relates_to']?.key || '';
                if (obiettivo && chiave && openRoomRef.current === ev.room_id) {
                  setMessages((prev) =>
                    prev.map((m) => {
                      if (m.id !== obiettivo) return m;
                      const gruppo = { ...(m.reazioni || {}) };
                      const corrente = gruppo[chiave] || { count: 0 };
                      gruppo[chiave] = {
                        count: corrente.count + 1,
                        mioEventId: ev.sender === client.userId ? ev.event_id : corrente.mioEventId,
                      };
                      return { ...m, reazioni: gruppo };
                    }),
                  );
                }
                continue;
              }
              if (ev.type === 'm.room.redaction' && ev.redacts) {
                if (openRoomRef.current === ev.room_id) {
                  setMessages((prev) => prev.filter((m) => m.id !== ev.redacts));
                }
                continue;
              }
              if (ev.type === 'm.room.message' && ev.event_id) {
                if (openRoomRef.current === ev.room_id) {
                  /* Debrief guidato: la domanda del bot viaggia come m.text con
                   * il campo extra guidato {step, totale, domanda}. Va riconosciuta
                   * ANCHE qui nel sync live: se resta 'normale' l'intercetto delle
                   * risposte non scatta e il bot non fa la domanda successiva. */
                  const guidatoLive = ev.content?.guidato as
                    | { step?: unknown; totale?: unknown; domanda?: unknown }
                    | undefined;
                  const guidatoOk = !!guidatoLive && typeof guidatoLive === 'object';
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
                        tipo:
                          ev.content?.msgtype === 'it.v6.debrief'
                            ? 'debrief'
                            : ev.content?.msgtype === 'it.v6.call'
                              ? 'call'
                              : guidatoOk
                                ? 'guidato'
                                : 'normale',
                        guidato:
                          guidatoOk && (typeof guidatoLive.step === 'number' || typeof guidatoLive.domanda === 'string')
                            ? {
                                step: typeof guidatoLive.step === 'number' ? guidatoLive.step : 0,
                                totale: typeof guidatoLive.totale === 'number' ? guidatoLive.totale : 5,
                                domanda: typeof guidatoLive.domanda === 'string' ? guidatoLive.domanda : '',
                              }
                            : undefined,
                        azione: ev.content?.azione,
                        allegato:
                          ev.content?.url &&
                          ['m.file', 'm.image', 'm.audio', 'm.video'].includes(ev.content?.msgtype || '')
                            ? {
                                nome: ev.content?.body || 'file',
                                url: ev.content.url,
                                mimetype: ev.content?.info?.mimetype || 'application/octet-stream',
                                size: ev.content?.info?.size || 0,
                                msgtype: ev.content?.msgtype || 'm.file',
                              }
                            : undefined,
                      },
                    ];
                  });
                }
                setRooms((prev) => {
                  const room = prev[ev.room_id as string];
                  if (!room) return prev;
                  return { ...prev, [room.id]: { ...room, lastActivity: ev.origin_server_ts || Date.now() } };
                });
                /* Lotto F: messaggio di un altro = suono + vibrazione (se le
                 * impostazioni lo vogliono) e notifica di sistema se l'app e'
                 * in background, come WhatsApp. Niente suono se la chat e'
                 * muta o se l'utente la sta gia' guardando. */
                if (ev.sender && ev.sender !== client.userId) {
                  let muta = false;
                  try {
                    muta = window.localStorage.getItem(`v6chat.muto.${ev.room_id}`) === '1';
                  } catch {
                    muta = false;
                  }
                  const impost = impostazioniRef.current;
                  suonaNotifica(impost, muta, openRoomRef.current === ev.room_id);
                  const mittente = (ev.sender.split(':')[0] || '').replace('@', '');
                  notificaDesktop(`V6 Chat \u00b7 ${mittente}`, ev.content?.body || 'Nuovo messaggio', impost.anteprima);
                }
              } else if (ev.type?.startsWith('m.call.')) {
                void gestoreChiamataRef.current?.gestisci(ev);
              } else if (['m.room.name', 'm.room.topic', 'm.space.child', 'm.room.member', 'm.room.create', 'it.v6.tipo'].includes(ev.type)) {
                refreshRoomInfo(ev.room_id);
              }
            }
          },
          () => {
            if (!cancelled) setTimeout(loop, 150);
          },
          (effimeri) => {
            for (const e of effimeri) {
              if (e.typing) {
                setStaScrivendo((prev) => ({
                  ...prev,
                  [e.roomId]: { utenti: e.typing!.filter((u) => u !== client.userId), ts: Date.now() },
                }));
              } else if (e.ricevute) {
                setLetture((prev) => {
                  const room = { ...(prev[e.roomId] || {}) };
                  for (const [eventId, ts] of Object.entries(e.ricevute!)) {
                    room[eventId] = Math.max(room[eventId] || 0, ts);
                  }
                  return { ...prev, [e.roomId]: room };
                });
              }
            }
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
    setFissati([]);
    try {
      const [history, fiss] = await Promise.all([
        clientRef.current.getMessages(roomId),
        clientRef.current.leggiFissati(roomId),
      ]);
      setMessages(history);
      setFissati(fiss);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Errore nel caricamento dei messaggi');
    } finally {
      setMessagesLoading(false);
    }
  }, []);

  const roomIdCorrente = view.kind === 'chat' ? view.roomId : null;

  /* Tasto indietro Android: entrare in chat aggiunge uno stato alla
   * cronologia, cosi' il back del telefono riapre l'elenco dei tavoli invece
   * di chiudere la PWA. Se l'uscita e' avvenuta via UI (senza popstate), la
   * pulizia toglie lo stato residuo dalla cronologia. */
  useEffect(() => {
    if (view.kind !== 'chat') return;
    window.history.pushState({ v6chat: true }, '');
    const onPopState = () => {
      setView({ kind: 'tavoli', spaceId: null });
    };
    window.addEventListener('popstate', onPopState);
    return () => {
      window.removeEventListener('popstate', onPopState);
      const stato = window.history.state as { v6chat?: boolean } | null;
      if (stato && stato.v6chat) window.history.back();
    };
  }, [view.kind, roomIdCorrente]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages]);

  /* Presenze della rubrica: mentre la rubrica è aperta le aggiorniamo ogni
   * minuto (online / ultimo accesso, come le app di messaggistica). */
  useEffect(() => {
    if (view.kind !== 'rubrica' || !clientRef.current) return;
    const utenti = (chi?.contatti || []).map((c) => c.utente);
    if (utenti.length === 0) return;
    let cancellato = false;
    const carica = async () => {
      const esiti = await Promise.all(
        utenti.map(async (u) => [u, await clientRef.current!.getPresenza(u)] as const),
      );
      if (!cancellato) setPresenze(Object.fromEntries(esiti));
    };
    void carica();
    const interval = window.setInterval(() => void carica(), 60000);
    return () => {
      cancellato = true;
      window.clearInterval(interval);
    };
  }, [view.kind, chi]);

  /* Il timer che fa scadere "sta scrivendo...": gira solo se qualcuno scrive. */
  const scrivendoOra =
    view.kind === 'chat'
      ? (() => {
          const voce = staScrivendo[view.roomId];
          return voce && voce.utenti.length > 0 && Date.now() - voce.ts < 7000 ? voce.utenti : null;
        })()
      : null;
  useEffect(() => {
    if (!scrivendoOra) return;
    const interval = window.setInterval(() => setAdesso(Date.now()), 2000);
    return () => window.clearInterval(interval);
  }, [scrivendoOra, staScrivendo]);

  /* La controparte esterna vede solo il suo tavolo e la sua chat: la apriamo
   * direttamente, senza farla passare dall'elenco dei tavoli. */
  const esternoChatApertaRef = useRef(false);
  const spazioCorrente = view.kind === 'tavoli' ? view.spaceId : null;
  useEffect(() => {
    if (!chi || chi.ruolo !== 'esterno' || esternoChatApertaRef.current) return;
    if (spazioCorrente !== null) return;
    const chat = Object.values(rooms).find((r) => !r.isSpace);
    if (chat) {
      esternoChatApertaRef.current = true;
      void openRoom(chat.id);
    }
  }, [chi, rooms, spazioCorrente, openRoom]);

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

  /* Risposta a una domanda del debrief guidato: va all'API, che la ripete
   * in chat col token dell'utente (resta nel transcript) e posta la prossima
   * domanda. Alla fine apre il dialog dell'email di riepilogo.
   * Ritorna true se il messaggio era una risposta (intercettata), false se
   * l'API non ha nessuna intervista attiva: in quel caso il client tace e
   * chi ha chiamato lo manda come messaggio normale (niente deadlock). */
  async function inviaRispostaGuidato(roomId: string, risposta: string): Promise<boolean> {
    if (!session) return false;
    const res = await debriefGuidatoV6(session.accessToken, roomId, 'risposta', { risposta });
    if (!res.ok) {
      if (res.motivo === 'nessuna' || res.motivo === 'fuori_dalla_chat' || res.motivo === 'completa' || res.motivo === 'stanza') {
        return false;
      }
      setError(res.error || 'Risposta non accettata: riprova tra poco.');
      return true;
    }
    if (res.completa) setEmailDebrief(roomId);
    return true;
  }

  /* Avvia (o riprende) il debrief guidato: il bot posta la prima domanda in chat. */
  async function handleDebriefGuidato(roomId: string) {
    if (!session) return;
    setGuidatoInCorso(true);
    const res = await debriefGuidatoV6(session.accessToken, roomId, 'avvia');
    setGuidatoInCorso(false);
    if (!res.ok) setError(res.error || 'Avvio del debrief guidato non riuscito');
  }

  /* Ferma l'intervista del bot: il debrief guidato resta sospeso/annullato. */
  async function handleGuidatoAnnulla(roomId: string) {
    if (!session) return;
    const res = await debriefGuidatoV6(session.accessToken, roomId, 'annulla');
    if (!res.ok) setError(res.error || 'Annullamento non riuscito');
  }

  async function handleSend(body: string, replyTo?: string) {
    if (view.kind !== 'chat' || !clientRef.current || !body.trim()) return;
    keepGatewayAwake(pushGateway);
    const roomId = view.roomId;
    /* Debrief guidato: se nel transcript c'e' una domanda del bot ancora
     * aperta, il messaggio va intercettato dall'API del debrief (che lo
     * ripete in chat e fa la prossima domanda). Lo guardo in tutto lo
     * storico, non solo l'ultimo messaggio: se l'utente ha scritto dopo la
     * domanda (con un bundle vecchio che non intercettava), il suo testo
     * resta sotto la domanda e il confronto sull'ultimo messaggio lo
     * escludeva per sempre. Se l'API non ha nessuna intervista attiva la
     * risposta torna un messaggio normale (fallback silenzioso). */
    const nonPending = messages.filter((m) => !m.pending);
    const ultimaDomanda = [...nonPending]
      .reverse()
      .find((m) => m.tipo === 'guidato' && m.sender !== clientRef.current!.userId);
    if (ultimaDomanda) {
      const intercettata = await inviaRispostaGuidato(roomId, body.trim());
      if (intercettata) return;
    }
    void clientRef.current.inviaTyping(roomId, false);
    typingRef.current = { roomId: null, at: 0 };
    const pending: ChatMessage = {
      id: `pending-${Date.now()}`,
      roomId,
      sender: clientRef.current.userId,
      body,
      ts: Date.now(),
      pending: true,
      rispostaA: replyTo ? { id: replyTo, autore: '', testo: '' } : undefined,
    };
    setMessages((prev) => [...prev, pending]);
    try {
      const sent = await clientRef.current.sendMessage(roomId, body, replyTo);
      setMessages((prev) => prev.map((m) => (m.id === pending.id ? sent : m)));
    } catch (err) {
      setMessages((prev) => prev.filter((m) => m.id !== pending.id));
      setError(err instanceof Error ? err.message : 'Invio non riuscito');
    }
  }

  /* "Sta scrivendo..." con throttle: al piu' un segnale ogni 3 secondi. */
  function handleTyping(roomId: string) {
    if (!clientRef.current) return;
    const ora = Date.now();
    if (typingRef.current.roomId !== roomId || ora - typingRef.current.at > 3000) {
      typingRef.current = { roomId, at: ora };
      void clientRef.current.inviaTyping(roomId, true);
    }
  }

  /* Ricevuta di lettura: quando la chat e' aperta e visibile, segnala l'ultimo
   * messaggio come letto (e' il meccanismo del "Visto"). */
  useEffect(() => {
    if (view.kind !== 'chat' || !clientRef.current || typeof document === 'undefined') return;
    if (document.visibilityState !== 'visible') return;
    const validi = messages.filter((m) => !m.pending);
    const ultimo = validi[validi.length - 1];
    if (!ultimo) return;
    if (ricevutaRef.current?.roomId === view.roomId && ricevutaRef.current?.eventId === ultimo.id) return;
    ricevutaRef.current = { roomId: view.roomId, eventId: ultimo.id };
    void clientRef.current.inviaRicevuta(view.roomId, ultimo.id);
  }, [messages, view]);

  /* Messaggi vocali: upload del blob + bolla audio. */
  async function handleInviaVocale(blob: Blob, durataSec: number) {
    if (view.kind !== 'chat' || !clientRef.current) return;
    keepGatewayAwake(pushGateway);
    const roomId = view.roomId;
    const nome = `vocale-${new Date().toISOString().slice(0, 19).replace(/[T:]/g, '-')}.webm`;
    const pending: ChatMessage = {
      id: `pending-${Date.now()}`,
      roomId,
      sender: clientRef.current.userId,
      body: nome,
      ts: Date.now(),
      pending: true,
      allegato: { nome, url: '', mimetype: 'audio/webm', size: blob.size, msgtype: 'm.audio' },
    };
    setMessages((prev) => [...prev, pending]);
    try {
      const inviato = await clientRef.current.inviaAudio(roomId, blob, durataSec, nome);
      setMessages((prev) => prev.map((m) => (m.id === pending.id ? inviato : m)));
    } catch (err) {
      setMessages((prev) => prev.filter((m) => m.id !== pending.id));
      setError(err instanceof Error ? err.message : 'Invio del vocale non riuscito');
    }
  }

  /* Modifica di un messaggio proprio (m.replace): ottimistica + server. */
  async function handleModifica(eventId: string, testo: string) {
    if (view.kind !== 'chat' || !clientRef.current || !testo.trim()) return;
    const roomId = view.roomId;
    try {
      await clientRef.current.modificaMessaggio(roomId, eventId, testo.trim());
      setMessages((prev) => prev.map((m) => (m.id === eventId ? { ...m, body: testo.trim(), modificato: true } : m)));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Modifica non riuscita');
    }
  }

  async function handleCancella(m: ChatMessage) {
    if (!clientRef.current || m.pending) return;
    try {
      await clientRef.current.cancellaMessaggio(m.roomId, m.id);
      setMessages((prev) => prev.filter((x) => x.id !== m.id));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Cancellazione non riuscita');
    }
  }

  /* Reazione con toggle: se la mia c'e' gia' la ridacto, altrimenti la aggiungo. */
  async function handleReagisci(m: ChatMessage, emoji: string) {
    if (!clientRef.current || m.pending) return;
    const mia = m.reazioni?.[emoji]?.mioEventId;
    try {
      setMessages((prev) =>
        prev.map((x) => {
          if (x.id !== m.id) return x;
          const gruppo = { ...(x.reazioni || {}) };
          const corrente = gruppo[emoji] || { count: 0 };
          if (mia) {
            const resto = corrente.count - 1;
            if (resto <= 0) delete gruppo[emoji];
            else gruppo[emoji] = { count: resto };
          } else {
            gruppo[emoji] = { count: corrente.count + 1, mioEventId: `locale-${Date.now()}` };
          }
          return { ...x, reazioni: Object.keys(gruppo).length ? gruppo : undefined };
        }),
      );
      if (mia && !mia.startsWith('locale-')) {
        await clientRef.current.rimuoviReazione(m.roomId, mia);
      } else if (!mia) {
        await clientRef.current.inviaReazione(m.roomId, m.id, emoji);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Reazione non riuscita');
    }
  }

  /* Notifiche granulari: mute per chat (regola push + fallback locale). */
  function handleMuto(roomId: string, muto: boolean) {
    try {
      if (muto) window.localStorage.setItem(`v6chat.muto.${roomId}`, '1');
      else window.localStorage.removeItem(`v6chat.muto.${roomId}`);
    } catch {
      /* localStorage pieno/bloccato: la regola push resta il canale vero */
    }
    void clientRef.current?.impostaMuto(roomId, muto);
  }

  /* Archiviazione: lo stato vive nell'account_data Matrix (segue l'utente sui
   * dispositivi); se il salvataggio remoto fallisce resta almeno lo stato
   * locale, cosi' il gesto non sembra morto. */
  function handleArchivia(roomId: string) {
    setArchivio((prev) => {
      if (prev.includes(roomId)) return prev;
      const nuovo = [...prev, roomId];
      void clientRef.current?.impostaArchivio(nuovo).catch(() => {});
      return nuovo;
    });
    if (openRoomRef.current === roomId) setView({ kind: 'tavoli', spaceId: null });
  }

  function handleRipristina(roomId: string) {
    setArchivio((prev) => {
      const nuovo = prev.filter((id) => id !== roomId);
      void clientRef.current?.impostaArchivio(nuovo).catch(() => {});
      return nuovo;
    });
  }

  /* Eliminazione chat (utente/utente): leave + forget, la chat sparisce
   * dall'elenco; la conferma arriva dal dialog PWA-safe (il window.confirm
   * e' soppresso in modalita' standalone). */
  async function handleEliminaChat(roomId: string) {
    if (!clientRef.current) return;
    await clientRef.current.eliminaChat(roomId);
    rimuoviChatDallElenco(roomId);
    setEliminaChatId(null);
  }

  /* Dopo l'eliminazione (per me o per tutti) la chat sparisce dall'elenco
   * e, se era aperta, si torna ai tavoli. */
  function rimuoviChatDallElenco(roomId: string) {
    setRooms((prev) => {
      const nuovo = { ...prev };
      delete nuovo[roomId];
      return nuovo;
    });
    setArchivio((prev) => {
      const nuovo = prev.filter((id) => id !== roomId);
      void clientRef.current?.impostaArchivio(nuovo).catch(() => {});
      return nuovo;
    });
    if (openRoomRef.current === roomId) setView({ kind: 'tavoli', spaceId: null });
  }

  /* Superadmin: cancella la stanza per TUTTI (purge admin via API). */
  async function handleEliminaPerTutti(roomId: string) {
    if (!session) return;
    const esito = await eliminaPerTutti(session.accessToken, roomId);
    if (!esito.ok) throw new Error(esito.error || 'Eliminazione per tutti non riuscita');
    rimuoviChatDallElenco(roomId);
    setEliminaChatId(null);
  }

  /* Messaggio programmato: lo sweeper del server lo invia all'ora stabilita. */
  async function handleProgrammaMessaggio(roomId: string, testo: string, quando: number) {
    if (!session) return false;
    const res = await programmaMessaggio(session.accessToken, roomId, { testo, inviaAlle: quando });
    if (!res.ok) {
      setError(res.error || 'Programmazione non riuscita');
      return false;
    }
    return true;
  }

  /* Debrief -> V6 Sign: apre l'invito di firma e lo annuncia in chat. */
  async function handleFirmaSign(m: ChatMessage) {
    if (!session) return;
    const res = await firmaDebriefConSign(session.accessToken, m.roomId);
    if (!res.ok || !res.link) {
      setError(res.error || 'Firma con V6 Sign non riuscita');
      return;
    }
    window.open(res.link, '_blank', 'noopener');
    await handleSend(`\u270D\uFE0F Debrief inviato a V6 Sign per la firma: ${res.link}`);
  }

  /* Allegato PDF della chat -> V6 Sign: il server scarica il media,
   * verifica il PDF e apre l'invito di firma con contesto della chat. */
  async function handleFirmaAllegato(m: ChatMessage) {
    if (!session || !m.allegato) return;
    const res = await firmaAllegatoConSign(session.accessToken, m.roomId, m.allegato.url, m.allegato.nome);
    if (!res.ok || !res.link) {
      setError(res.error || 'Firma dell\u2019allegato non riuscita');
      return;
    }
    window.open(res.link, '_blank', 'noopener');
  }

  /* Correzione del debrief: apre il modulo che riprende le risposte del
   * debrief guidato (o le sezioni dell'ultimo debrief AI) e ripubblica
   * una nuova versione. */
  function handleCorreggiDebrief(roomId: string) {
    setModificaDebrief(roomId);
  }

  async function handleEsporta(roomId: string) {
    if (!session) return;
    const res = await esportaChatPdf(session.accessToken, roomId);
    if (!res.ok) setError(res.error || 'Export non riuscito');
  }

  /* Il nome arriva dal dialogo: window.prompt è soppresso dalle PWA
   * installate in modalità standalone e la creazione sembrava non funzionare. */
  async function handleCreateChatInSpace(spaceId: string, name: string) {
    if (!clientRef.current) return;
    /* Il bot entra in ogni nuova chat: è lui che prepara i debrief.
     * E entrano TUTTI i membri del tavolo: la chat di lavoro appartiene al
     * tavolo, non solo a chi la crea (prima chi non veniva invitato non
     * vedeva la chat — es. "Sauna" creata da Martina, invisibile a Denis). */
    const membriTavolo = (rooms[spaceId]?.membri || []).filter(
      (m) => m && m !== clientRef.current!.userId,
    );
    const invitati = Array.from(new Set([...membriTavolo, ...(chi?.bot ? [chi.bot] : [])]));
    const roomId = await clientRef.current.createRoom({
      name,
      parentId: spaceId,
      invitati,
    });
    await refreshRoomInfo(roomId);
    await refreshRoomInfo(spaceId);
    setView({ kind: 'chat', roomId });
  }

  /* Nuovo gruppo (stile WhatsApp): chat autonoma con nome e membri scelti
   * dalla rubrica azienda; anche qui il bot entra per i debrief. */
  async function handleCreaGruppo(nome: string, invitati: string[]) {
    if (!clientRef.current) return;
    const roomId = await clientRef.current.createRoom({
      name: nome,
      invitati: [...invitati, ...(chi?.bot ? [chi.bot] : [])],
    });
    await refreshRoomInfo(roomId);
    setView({ kind: 'chat', roomId });
  }

  /* Ricarica la cronologia dopo un evento che aggiunge messaggi (call,
   * debrief): solo se la chat è ancora aperta. */
  async function ricaricaMessaggi(roomId: string) {
    if (!clientRef.current || openRoomRef.current !== roomId) return;
    try {
      const storia = await clientRef.current.getMessages(roomId);
      if (openRoomRef.current === roomId) setMessages(storia);
    } catch {
      /* la chat mostra i messaggi che ha già */
    }
  }

  /* Programma una call (non la chiama subito): il server la registra come
   * stato 'it.v6.call.programmata' (bot la annuncia in chat e ricorda il
   * debrief a fine+30min), poi si apre il calendario precompilato per
   * salvare l'evento con Meet generato da Google. */
  async function handleProgrammaCall(dati: {
    titolo: string;
    inizio: number;
    fine: number;
    partecipanti: string[];
    note: string;
    emails: string[];
  }) {
    if (view.kind !== 'chat' || !session) return;
    const roomId = view.roomId;
    const res = await programmaCall(session.accessToken, roomId, {
      titolo: dati.titolo,
      inizio: dati.inizio,
      fine: dati.fine,
      partecipanti: dati.partecipanti,
      note: dati.note,
    });
    if (!res.ok) {
      setError(res.error || 'Programmazione non riuscita');
      return;
    }
    setProgrammaCallOpen(false);
    window.open(
      linkCalendario({ titolo: dati.titolo, inizio: dati.inizio, fine: dati.fine, note: dati.note, emails: dati.emails }),
      '_blank',
      'noopener',
    );
    await ricaricaMessaggi(roomId);
  }

  /* Chiamata interna WebRTC (solo chat 1:1): audio direttamente in app. */
  async function handleChiama(roomId: string, peer: string) {
    try {
      await gestoreChiamataRef.current?.chiama(roomId, peer);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Chiamata non riuscita');
    }
  }

  /* Upload di un file in chat (max 10 MB, il limite sta anche nel client). */
  async function handleAllega(file: File) {
    if (view.kind !== 'chat' || !clientRef.current) return;
    keepGatewayAwake(pushGateway);
    const roomId = view.roomId;
    const pending: ChatMessage = {
      id: `pending-${Date.now()}`,
      roomId,
      sender: clientRef.current.userId,
      body: file.name,
      ts: Date.now(),
      pending: true,
      allegato: { nome: file.name, url: '', mimetype: file.type, size: file.size, msgtype: 'm.file' },
    };
    setMessages((prev) => [...prev, pending]);
    try {
      const inviato = await clientRef.current.inviaFile(roomId, file);
      setMessages((prev) => prev.map((m) => (m.id === pending.id ? inviato : m)));
    } catch (err) {
      setMessages((prev) => prev.filter((m) => m.id !== pending.id));
      setError(err instanceof Error ? err.message : 'Upload non riuscito');
    }
  }

  async function handleScaricaAllegato(m: ChatMessage) {
    if (!clientRef.current || !m.allegato?.url) return;
    try {
      if (m.allegato.cifrato) {
        /* Allegato riservato: serve la passphrase del tavolo (S2). */
        const roomId = m.roomId;
        let passphrase = '';
        try {
          passphrase = window.localStorage.getItem(`v6chat.chiave.${roomId}`) || '';
        } catch {
          /* localStorage bloccato: chiediamo la passphrase ogni volta */
        }
        if (!passphrase) {
          setRiservatoRichiesta(m);
          return;
        }
        await clientRef.current.scaricaAllegatoCifrato(m.allegato.url, m.allegato.nome, passphrase, m.allegato.cifrato.iv, roomId);
        return;
      }
      await clientRef.current.scaricaAllegato(m.allegato.url, m.allegato.nome);
    } catch (err) {
      setError('Download non riuscito: controlla la passphrase del documento riservato');
    }
  }

  /* Allegato riservato (S2): cifra nel browser e invia; la passphrase resta
   * sul dispositivo per i prossimi download di questa chat. */
  async function handleAllegaRiservato(file: File, passphrase: string) {
    if (view.kind !== 'chat' || !clientRef.current) return;
    try {
      window.localStorage.setItem(`v6chat.chiave.${view.roomId}`, passphrase);
    } catch {
      /* ok: la chiederemo di nuovo al download */
    }
    keepGatewayAwake(pushGateway);
    const roomId = view.roomId;
    const pending: ChatMessage = {
      id: `pending-${Date.now()}`,
      roomId,
      sender: clientRef.current.userId,
      body: '🔒 ' + file.name,
      ts: Date.now(),
      pending: true,
      allegato: { nome: file.name, url: '', mimetype: 'application/octet-stream', size: file.size, msgtype: 'm.file' },
    };
    setMessages((prev) => [...prev, pending]);
    try {
      const inviato = await clientRef.current.inviaFileCifrato(roomId, file, passphrase);
      setMessages((prev) => prev.map((x) => (x.id === pending.id ? inviato : x)));
    } catch (err) {
      setMessages((prev) => prev.filter((x) => x.id !== pending.id));
      setError(err instanceof Error ? err.message : 'Cifratura o upload non riusciti');
    }
  }

  /* Fixa (pin): la barra fissa in cima alla chat mostra il messaggio. */
  async function handleFissa(m: ChatMessage) {
    if (!clientRef.current || view.kind !== 'chat') return;
    const roomId = view.roomId;
    const giaFissato = fissati.includes(m.id);
    const nuovo = giaFissato ? fissati.filter((id) => id !== m.id) : [...fissati, m.id];
    setFissati(nuovo);
    try {
      await clientRef.current.fissaMessaggio(roomId, m.id, !giaFissato);
    } catch (err) {
      setFissati(fissati);
      setError(err instanceof Error ? err.message : 'Fissaggio non riuscito (serve essere il creatore della chat)');
    }
  }

  /* Inoltra: copia il testo del messaggio in un'altra chat (con prefisso). */
  async function handleInoltra(destinazione: string) {
    if (!clientRef.current || !inoltraMsg) return;
    const m = inoltraMsg;
    setInoltraMsg(null);
    try {
      await clientRef.current.sendMessage(destinazione, `↪ ${m.body}`);
      await refreshRoomInfo(destinazione);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Inoltro non riuscito');
    }
  }

  /* Sondaggio: evento timeline dedicato, i voti sono reazioni chiavate. */
  async function handleCreaSondaggio(domanda: string, opzioni: string[]) {
    if (!clientRef.current || view.kind !== 'chat') return;
    await clientRef.current.inviaSondaggio(view.roomId, domanda, opzioni);
    await ricaricaMessaggi(view.roomId);
  }

  /* Riassunto AI "cosa mi sono perso": il bot posta in chat il punto. */
  async function handleRiassunto() {
    if (view.kind !== 'chat' || !session || riassuntoInCorso) return;
    const roomId = view.roomId;
    setRiassuntoInCorso(true);
    const res = await richiediRiassunto(session.accessToken, roomId);
    setRiassuntoInCorso(false);
    if (res.ok) {
      await ricaricaMessaggi(roomId);
    } else {
      setError(res.error || 'Riassunto non riuscito');
    }
  }

  /* Profilo: foto e nome visualizzato (Matrix profile, sincronizzati). */
  async function handleImpostaAvatar(file: File) {
    if (!clientRef.current) return;
    await clientRef.current.impostaAvatar(file, file.name, file.type || 'image/png');
    setProfilo((p) => ({ ...p, avatarUrl: 'aggiornato' }));
    const nuovo = await clientRef.current!.profiloDi(clientRef.current!.userId);
    setProfilo(nuovo);
  }

  async function handleImpostaNome(nome: string) {
    if (!clientRef.current) return;
    await clientRef.current.impostaNomeVisualizzato(nome);
    setProfilo((p) => ({ ...p, nome }));
  }

  function chiaveRiservata(roomId: string): string {
    try {
      return window.localStorage.getItem(`v6chat.chiave.${roomId}`) || '';
    } catch {
      return '';
    }
  }

  /* Lotto F: salva le impostazioni personali (tono, vibrazione, silenzio
   * notturno) su questo dispositivo. */
  function handleImpostazioni(nuove: Impostazioni) {
    setImpostazioni(nuove);
    salvaImpostazioni(nuove);
  }

  /* G1: collega il Calendario Google (apre il consenso OAuth in una nuova
   * finestra; la conferma arriva via callback sul server). */
  async function handleCollegaGoogle() {
    if (!session || googleOccupato) return;
    setGoogleOccupato(true);
    try {
      const r = await avviaCollegamentoGoogle(session.accessToken);
      if (r.ok && r.url) {
        window.open(r.url, '_blank', 'noopener');
        setError('Completa il consenso Google nella finestra aperta: torna qui quando hai finito.');
      } else {
        setError(r.error || 'Collegamento Google non disponibile');
      }
    } finally {
      setGoogleOccupato(false);
    }
  }

  /* Ricarica lo stato Google (dopo che l'utente ha chiuso la finestra OAuth). */
  async function ricaricaGoogle() {
    if (!session) return;
    const s = await statoGoogle(session.accessToken);
    if (s.ok) setGoogle({ connesso: !!s.connesso, email: s.email || '' });
  }

  /* G1: disconnette l'account Google (solo lettura, un tap). */
  async function handleScollegaGoogle() {
    if (!session || googleOccupato) return;
    setGoogleOccupato(true);
    try {
      const r = await scollegaGoogleAccount(session.accessToken);
      if (r.ok) setGoogle({ connesso: false, email: '' });
      else setError(r.error || 'Scollegamento non riuscito');
    } finally {
      setGoogleOccupato(false);
    }
  }

  /* Guida: tocco su un pulsante del menu → la domanda appare in chat e il
   * bot risponde all'istante (la risposta arriva col long-poll). */
  async function handleMenuAiuto(m: ChatMessage, voce: { id: string; titolo: string }) {
    if (!clientRef.current || view.kind !== 'chat') return;
    try {
      await clientRef.current.sendMessage(view.roomId, `❓ ${voce.titolo}`);
      const r = await chiediAiuto(session?.accessToken || '', view.roomId, voce.id);
      if (!r.ok) setError(r.error || 'Il bot non ha risposto: riprova tra poco.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Richiesta non riuscita');
    }
  }

  /* Lotto A: voto di un sondaggio = reazione chiaviata, poi ricarico i contatori. */
  async function handleVotaSondaggio(m: ChatMessage, opzione: string) {
    if (!clientRef.current || view.kind !== 'chat' || !m.sondaggio) return;
    try {
      await clientRef.current.votaSondaggio(view.roomId, m.id, opzione);
      await ricaricaMessaggi(view.roomId);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Voto non registrato');
    }
  }

  /* Lotto S2: download di un allegato riservato con la passphrase del dialog
   * (arriva dal pannello di sblocco, non dal localStorage). */
  async function handleScaricaCifrato(m: ChatMessage, passphrase: string) {
    if (!clientRef.current || !m.allegato?.url) return;
    try {
      window.localStorage.setItem(`v6chat.chiave.${m.roomId}`, passphrase);
    } catch {
      /* ok: al prossimo download la ridomanderemo */
    }
    try {
      await clientRef.current.scaricaAllegatoCifrato(
        m.allegato.url,
        m.allegato.nome,
        passphrase,
        m.allegato.cifrato?.iv || '',
        m.roomId,
      );
    } catch {
      setError('Passphrase errata o file non decifrabile');
    }
  }

  /* Gate debrief: il bot legge il transcript e pubblica il riassunto (o la
   * versione aggiornata); senza AI sul server si apre la scrittura manuale. */
  async function handlePreparaDebrief() {
    if (view.kind !== 'chat' || !session) return;
    const roomId = view.roomId;
    setDebriefInCorso(true);
    const res = await preparaDebrief(session.accessToken, roomId);
    setDebriefInCorso(false);
    if (res.ok) {
      setGateCall(null);
      await ricaricaMessaggi(roomId);
      return;
    }
    if (res.motivo === 'ai_non_configurata') {
      setDebriefManuale(roomId);
      return;
    }
    if (res.motivo === 'bot_assente') {
      setError(
        chi?.bot
          ? `Per il debrief automatico invita il bot V6 (${chi.bot}) in questa chat`
          : 'Il bot V6 non è configurato sul server',
      );
      return;
    }
    setError(res.error || 'Debrief non riuscito: riprova tra poco.');
  }

  async function handlePubblicaDebriefManuale(testo: string) {
    if (view.kind !== 'chat' || !session || !clientRef.current) return;
    const roomId = view.roomId;
    const versione = messages.filter((m) => m.tipo === 'debrief').length + 1;
    setDebriefManuale(null);
    try {
      await clientRef.current.sendDebriefManuale(roomId, testo, versione);
      setGateCall(null);
      await ricaricaMessaggi(roomId);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Pubblicazione non riuscita');
    }
  }

  /* Chat diretta con un collega della rubrica: se esiste già una chat con
   * solo lui la riapriamo, invece di accumulare chat vuote. */
  async function handleApriDM(userId: string) {
    if (!clientRef.current) return;
    try {
      const esistente = Object.values(rooms).find(
        (r) => !r.isSpace && r.membri && r.membri.length <= 2 && r.membri.includes(userId),
      );
      const roomId = esistente ? esistente.id : await clientRef.current.createDM(userId);
      await refreshRoomInfo(roomId);
      setView({ kind: 'chat', roomId });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Apertura della chat non riuscita');
    }
  }

  function handleLogout() {
    clearSession();
    setSession(null);
    setRooms({});
    setArchivio([]);
    setChi(null);
    setView({ kind: 'loading' });
  }

  /* Creazione tavolo (solo amministrazione e chief agent): gli invitati si
   * scelgono dalla rubrica; per la controparte esterna (tavolo bianco) prima
   * si crea l'account, poi si invita insieme agli altri. Gli amministratori
   * entrano sempre come moderatori (livello 100) del nuovo tavolo. */
  async function handleCreaTavolo(dati: {
    nome: string;
    descrizione: string;
    invitati: string[];
    esterno?: { nome: string; password: string };
    tipo?: string;
  }) {
    if (!clientRef.current || !session) return;
    const invitati = [...dati.invitati];
    if (dati.esterno) {
      const creato = await creaUtenteEsterno(session.accessToken, dati.esterno.nome, dati.esterno.password);
      if (!creato.ok || !creato.utente) {
        throw new Error(creato.error || 'Creazione account esterno non riuscita');
      }
      invitati.push(creato.utente);
    }
    const moderatori = (chi?.contatti || []).filter((c) => c.ruolo === 'admin').map((c) => c.utente);
    const tavoloId = await clientRef.current.createTavolo({
      name: dati.nome,
      topic: dati.descrizione,
      invitati,
      moderatori,
      tipo: dati.tipo,
    });
    await refreshRoomInfo(tavoloId);
    if (dati.esterno) {
      const utenteEsterno = invitati[invitati.length - 1];
      if (utenteEsterno) setQrInvito({ utente: utenteEsterno, password: dati.esterno.password });
    }
    setView({ kind: 'tavoli', spaceId: tavoloId });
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
    /* Lotto F: le impostazioni personali vivono in localStorage. */
    setImpostazioni(leggiImpostazioni());
  }, []);

  /* Push a app chiusa: all'accesso chiede all'API chiave VAPID e gateway.
   * Se l'API non ha ancora le env VAPID l'interruttore resta nascosto. */
  useEffect(() => {
    if (!session) return;
    let vivo = true;
    void statoPushV6(session.accessToken).then((s) => {
      if (!vivo) return;
      setPushDisponibile(Boolean(s.ok && s.attivo && s.chiavePubblica));
      if (s.ok && s.gateway) setPushGateway(s.gateway);
    });
    return () => {
      vivo = false;
    };
  }, [session]);

  useEffect(() => {
    if (!session || !pushGateway) return;
    keepGatewayAwake(pushGateway);
    const interval = window.setInterval(() => keepGatewayAwake(pushGateway), 10 * 60 * 1000);
    const onVisible = () => {
      if (document.visibilityState === 'visible') keepGatewayAwake(pushGateway);
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.clearInterval(interval);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [session, pushGateway]);

  async function handleEnablePush() {
    if (!session) return;
    /* La chiave VAPID arriva sempre fresca dall'API: se non c'e', il server
     * non e' ancora configurato e nascondiamo il pulsante. */
    const stato = await statoPushV6(session.accessToken);
    if (!stato.ok || !stato.attivo || !stato.chiavePubblica) {
      setPushDisponibile(false);
      return;
    }
    setPushDisponibile(true);
    if (stato.gateway) setPushGateway(stato.gateway);
    /* L'abbonamento lo salva l'API (account_data + pusher su Synapse):
     * il client non parla piu' direttamente con il pusher. */
    const result = await enablePush(stato.chiavePubblica, async (sottoscrizioneJson) => {
      const esito = await attivaPushV6(session.accessToken, JSON.parse(sottoscrizioneJson), 'PWA telefono');
      if (!esito.ok) throw new Error(esito.error || 'Registrazione push non riuscita');
    });
    setPushState(result === 'granted' ? 'on' : result === 'denied' ? 'blocked' : 'off');
  }

  async function handleDisablePush() {
    if (!session) return;
    try {
      const registration = await navigator.serviceWorker.getRegistration('/chat/sw.js');
      const abbonamento = registration && (await registration.pushManager.getSubscription());
      if (abbonamento) await abbonamento.unsubscribe();
    } catch {
      /* Meglio restare iscritti che bloccare l'app. */
    }
    await disattivaPushV6(session.accessToken);
    setPushState('off');
  }

  /* Il dito passa: si entra. Se l'autenticatore rifiuta, la serratura resta
   * e mostra il messaggio di riprova (o il ritorno al login con password). */
  async function handleSbloccaImpronta() {
    if (await chiediImpronta()) {
      setBloccoImpronta(false);
      setImprontaNegata(false);
    } else {
      setImprontaNegata(true);
    }
  }

  /* Attiva/disattiva lo sblocco con impronta dalle Impostazioni. Ritorna
   * un messaggio d'errore (o null se andata bene) per il pannello. */
  async function handleAttivaImpronta(): Promise<string | null> {
    if (!(await improntaDisponibile())) {
      return 'Non disponibile su questo dispositivo: serve un sensore di impronta/volto (e connessione sicura).';
    }
    try {
      await registraImpronta();
      setImprontaAttiva(true);
      return null;
    } catch (err) {
      return err instanceof Error ? err.message : 'Registrazione dell\'impronta non riuscita';
    }
  }

  function handleRimuoviImpronta() {
    rimuoviImpronta();
    setImprontaAttiva(false);
  }

  /* Serratura: niente chat finche' il dito non passa (o si riparte dal login). */
  if (session && bloccoImpronta) {
    return (
      <SerraturaImpronta
        negata={improntaNegata}
        onProva={() => void handleSbloccaImpronta()}
        onPassword={() => {
          clearSession();
          setBloccoImpronta(false);
          setImprontaNegata(false);
          setSession(null);
        }}
      />
    );
  }

  if (!session) {
    return <LoginScreen onLoggedIn={setSession} />;
  }

  return (
    <div className="flex h-[100dvh] overflow-hidden v6-chat-shell">
      {organizzazione && session && (
        <OrganizzazioneDialog
          chi={chi}
          token={session.accessToken}
          onChiudi={() => setOrganizzazione(false)}
          onAssegnato={() => {
            if (session) void chiSono(session.accessToken).then((c) => setChi(c));
          }}
        />
      )}

      <Sidebar
        tavoli={tavoli}
        standaloneRooms={standaloneRooms}
        archivio={archivio}
        onArchivia={handleArchivia}
        onRipristina={handleRipristina}
        onEliminaChat={(id) => setEliminaChatId(id)}
        onNuovoGruppo={
          chi
            ? () => {
                setSidebarOpen(false);
                setNuovoGruppo(true);
              }
            : undefined
        }
        activeRoomId={view.kind === 'chat' ? view.roomId : null}
        userId={session.userId}
        pushState={pushState}
        pushAvailable={pushDisponibile}
        rubricaAttiva={view.kind === 'rubrica'}
        calendarioAttiva={view.kind === 'calendario'}
        tavoliAttiva={view.kind === 'tavoli'}
        onApriTavoli={() => {
          setSidebarOpen(false);
          setView({ kind: 'tavoli', spaceId: null });
        }}
        kpiAttiva={view.kind === 'kpi'}
        onApriKpi={
          chi?.puoGestireRuoli
            ? () => {
                setSidebarOpen(false);
                setView({ kind: 'kpi' });
              }
            : undefined
        }
        onApriRubrica={() => {
          setSidebarOpen(false);
          setView({ kind: 'rubrica' });
        }}
        onApriCalendario={() => {
          setSidebarOpen(false);
          setView({ kind: 'calendario' });
        }}
        onApriRicerca={() => {
          setSidebarOpen(false);
          setRicerca(true);
        }}
        onApriDispositivi={() => {
          setSidebarOpen(false);
          setDispositiviOpen(true);
        }}
        onApriImpostazioni={() => {
          setSidebarOpen(false);
          setImpostazioniOpen(true);
        }}
        onApriProfilo={() => {
          setSidebarOpen(false);
          setImpostazioniOpen(true);
        }}
        comunicazioni={chi?.comunicazioni}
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
            rooms={rooms}
            roomsOfSpace={roomsOfCurrentSpace}
            chi={chi}
            client={clientRef.current}
            onNuovoTavolo={() => setNuovoTavolo(true)}
            onApriOrganizzazione={() => setOrganizzazione(true)}
            onOpenRoom={openRoom}
            onOpenTavolo={(id) => setView({ kind: 'tavoli', spaceId: id || null })}
            onCreateChat={() => view.spaceId && setNuovaChatSpaceId(view.spaceId)}
            onOpenSidebar={() => setSidebarOpen(true)}
          />
        )}

        {view.kind === 'rubrica' && (
          <RubricaView
            contatti={chi?.contatti || []}
            presenze={presenze}
            mioUtente={session.userId}
            onApriProfilo={(userId) => setView({ kind: 'profilo-utente', userId })}
            onApriProfiloProprio={() => {
              setSidebarOpen(false);
              setImpostazioniOpen(true);
            }}
            onOpenSidebar={() => setSidebarOpen(true)}
          />
        )}

        {view.kind === 'profilo-utente' &&
          (() => {
            const contatto = (chi?.contatti || []).find((c) => c.utente === view.userId);
            if (!contatto) {
              return (
                <div className="flex flex-1 flex-col items-center justify-center gap-3 p-8 text-center">
                  <p className="text-sm text-brand-muted">Questo contatto non è più in rubrica.</p>
                  <button onClick={() => setView({ kind: 'rubrica' })} className="btn-primary">
                    Torna alla rubrica
                  </button>
                </div>
              );
            }
            return (
              <ProfiloUtenteView
                contatto={contatto}
                presenza={presenze[contatto.utente] || null}
                onApriChat={(userId) => void handleApriDM(userId)}
                onIndietro={() => setView({ kind: 'rubrica' })}
                onOpenSidebar={() => setSidebarOpen(true)}
              />
            );
          })()}

        {view.kind === 'calendario' && (
          <CalendarioView
            token={session.accessToken}
            onApriChat={(roomId) => void openRoom(roomId)}
            onOpenSidebar={() => setSidebarOpen(true)}
          />
        )}

        {view.kind === 'kpi' && (
          <KpiView token={session.accessToken} onOpenSidebar={() => setSidebarOpen(true)} />
        )}

        {nuovaChatSpaceId && (
          <NuovaChatDialog
            onChiudi={() => setNuovaChatSpaceId(null)}
            onCrea={async (nome) => {
              await handleCreateChatInSpace(nuovaChatSpaceId, nome);
              setNuovaChatSpaceId(null);
            }}
          />
        )}

        {nuovoGruppo && chi && (
          <NuovoGruppoDialog
            chi={chi}
            onChiudi={() => setNuovoGruppo(false)}
            onCrea={async (nome, invitati) => {
              await handleCreaGruppo(nome, invitati);
              setNuovoGruppo(false);
            }}
          />
        )}

        {eliminaChatId && (
          <ConfermaEliminaChatDialog
            nome={rooms[eliminaChatId]?.name || 'questa chat'}
            superadmin={chi?.ruolo === 'superadmin'}
            onChiudi={() => setEliminaChatId(null)}
            onConferma={() => handleEliminaChat(eliminaChatId)}
            onEliminaPerTutti={() => handleEliminaPerTutti(eliminaChatId)}
          />
        )}

        {nuovoTavolo && (
          <NuovoTavoloDialog
            chi={chi}
            onChiudi={() => setNuovoTavolo(false)}
            onCrea={async (dati) => {
              await handleCreaTavolo(dati);
              setNuovoTavolo(false);
            }}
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
            gateDebrief={gateCall === view.roomId}
            debriefInCorso={debriefInCorso}
            onProgramma={() => setProgrammaCallOpen(true)}
            puoChiamare={(currentRoom.membri?.length || 0) === 2 && !currentRoom.isSpace}
            chiamataStato={chiamata && chiamata.roomId === view.roomId ? chiamata.stato : null}
            durataChiamata={durataChiamata}
            onChiama={(peer) => void handleChiama(view.roomId, peer)}
            onRiattacca={() => void gestoreChiamataRef.current?.riattacca()}
            onAllega={(file) => handleAllega(file)}
            onScaricaAllegato={(m) => void handleScaricaAllegato(m)}
            onPreparaDebrief={() => void handlePreparaDebrief()}
            onDebriefGuidato={() => void handleDebriefGuidato(view.roomId)}
            debriefGuidatoInCorso={guidatoInCorso}
            onAnnullaGuidato={() => void handleGuidatoAnnulla(view.roomId)}
            onCorreggiDebrief={() => handleCorreggiDebrief(view.roomId)}
            scrivendo={scrivendoOra}
            visto={calcolaVisto(messages, letture[view.roomId], session.userId)}
            muto={(() => {
              try {
                return window.localStorage.getItem(`v6chat.muto.${view.roomId}`) === '1';
              } catch {
                return false;
              }
            })()}
            onMuto={(muto) => handleMuto(view.roomId, muto)}
            onTyping={() => handleTyping(view.roomId)}
            onModifica={(id, testo) => handleModifica(id, testo)}
            onCancella={(m) => void handleCancella(m)}
            onReagisci={(m, emoji) => void handleReagisci(m, emoji)}
            onInviaVocale={async (blob, sec) => {
              await handleInviaVocale(blob, sec);
            }}
            onEsporta={() => void handleEsporta(view.roomId)}
            onProgrammaMessaggio={(testo, quando) => handleProgrammaMessaggio(view.roomId, testo, quando)}
            onFirmaSign={(m) => void handleFirmaSign(m)}
            firmaAbilitata={firmaAbilitata}
            onFirmaAllegato={(m) => void handleFirmaAllegato(m)}
            risolutoreUrl={(mxc) => clientRef.current!.urlAllegato(mxc)}
            /* Lotto A-E + F: fissati, inoltra, sondaggi, riassunto AI, allegati
             * riservati, canale in sola lettura, profilo. */
            fissati={fissati}
            onFissa={(m) => void handleFissa(m)}
            onInoltra={(m) => setInoltraMsg(m)}
            onSondaggio={() => setSondaggioAperto(true)}
            onRiassunto={() => void handleRiassunto()}
            riassuntoInCorso={riassuntoInCorso}
            solaLettura={
              !!chi?.comunicazioni &&
              chi.comunicazioni === view.roomId &&
              chi?.ruolo !== 'superadmin' &&
              chi?.ruolo !== 'admin' &&
              chi?.ruolo !== 'chief'
            }
            onAllegaRiservato={(f, p) => handleAllegaRiservato(f, p)}
            onVotaSondaggio={(m, o) => void handleVotaSondaggio(m, o)}
            onMenuAiuto={(m, v) => void handleMenuAiuto(m, v)}
            nascondiExport={chi?.ruolo === 'esterno'}
          />
        )}

        {programmaCallOpen && view.kind === 'chat' && (
          <ProgrammaCallDialog
            chi={chi}
            nomeChat={currentRoom?.name || ''}
            onChiudi={() => setProgrammaCallOpen(false)}
            onProgramma={(dati) => void handleProgrammaCall(dati)}
          />
        )}

        {chiamata?.stato === 'in-arrivo' && (
          <ChiamataInArrivo
            peer={chiamata.peer}
            onRispondi={() => {
              gestoreChiamataRef.current?.rispondi().catch((err) => setError(err instanceof Error ? err.message : 'Risposta non riuscita'));
            }}
            onRifiuta={() => void gestoreChiamataRef.current?.rifiuta()}
          />
        )}

        {modificaDebrief && (
          <ModificaDebriefDialog
            token={session.accessToken}
            roomId={modificaDebrief}
            onChiudi={() => setModificaDebrief(null)}
          />
        )}

        {emailDebrief && (
          <EmailDebriefDialog
            token={session.accessToken}
            roomId={emailDebrief}
            onChiudi={() => setEmailDebrief(null)}
          />
        )}

        {debriefManuale && (
          <DebriefDialog
            token={session.accessToken}
            roomId={debriefManuale}
            versione={messages.filter((m) => m.tipo === 'debrief').length + 1}
            onChiudi={() => setDebriefManuale(null)}
            onPubblica={(testo) => void handlePubblicaDebriefManuale(testo)}
          />
        )}

        {dispositiviOpen && session && (
          <PannelloDispositivi
            client={clientRef.current}
            dispositivoCorrente={session.deviceId}
            onChiudi={() => setDispositiviOpen(false)}
            onLogoutTutti={() => {
              setDispositiviOpen(false);
              handleLogout();
            }}
          />
        )}

        {ricerca && session && (
          <RicercaDialog
            client={clientRef.current}
            rooms={rooms}
            onChiudi={() => setRicerca(false)}
            onApri={(roomId) => {
              setRicerca(false);
              void openRoom(roomId);
            }}
          />
        )}

        {qrInvito && <QrInvitoDialog dati={qrInvito} onChiudi={() => setQrInvito(null)} />}

        {/* Lotto A-E + F: sondaggi, inoltro, profilo/impostazioni, sblocco allegati riservati. */}
        {sondaggioAperto && view.kind === 'chat' && (
          <SondaggioDialog
            onChiudi={() => setSondaggioAperto(false)}
            onCrea={async (domanda, opzioni) => {
              await handleCreaSondaggio(domanda, opzioni);
              setSondaggioAperto(false);
            }}
          />
        )}

        {inoltraMsg && (
          <InoltraDialog
            tavoli={tavoli}
            rooms={rooms}
            chatDirette={standaloneRooms.filter((r) => !archivio.includes(r.id))}
            onChiudi={() => setInoltraMsg(null)}
            onInoltra={(dest) => void handleInoltra(dest)}
          />
        )}

        {riservatoRichiesta && (
          <RiservatoPassDialog
            nome={riservatoRichiesta.allegato?.nome || 'documento'}
            precompilata={chiaveRiservata(riservatoRichiesta.roomId)}
            onChiudi={() => setRiservatoRichiesta(null)}
            onConferma={(pass) => {
              const m = riservatoRichiesta;
              setRiservatoRichiesta(null);
              void handleScaricaCifrato(m, pass);
            }}
          />
        )}

        {(impostazioniOpen || profiloAperto) && session && (
          <ImpostazioniDialog
            impostazioni={impostazioni}
            profilo={profilo}
            pushState={pushState}
            pushAvailable={pushDisponibile}
            onDisattivaPush={() => void handleDisablePush()}
            userId={session.userId}
            onChiudi={() => {
              setImpostazioniOpen(false);
              setProfiloAperto(false);
            }}
            onSalva={handleImpostazioni}
            onImpostaAvatar={(f) => handleImpostaAvatar(f)}
            onImpostaNome={(n) => handleImpostaNome(n)}
            google={google}
            googleOccupato={googleOccupato}
            onCollegaGoogle={() => void handleCollegaGoogle()}
            onRicaricaGoogle={() => void ricaricaGoogle()}
            onScollegaGoogle={() => void handleScollegaGoogle()}
            improntaAttiva={improntaAttiva}
            onAttivaImpronta={() => handleAttivaImpronta()}
            onRimuoviImpronta={handleRimuoviImpronta}
          />
        )}

        <audio ref={audioRef} autoPlay className="hidden" />

        {view.kind === 'chat' && !currentRoom && (
          <div className="flex flex-1 items-center justify-center text-brand-muted">Chat non disponibile</div>
        )}

        {error && (
          <div className="pointer-events-none fixed bottom-4 left-1/2 z-50 -translate-x-1/2">
            <div className="pointer-events-auto flex items-center gap-3 rounded-lg bg-violet-950 px-4 py-3 text-sm text-white shadow-hover">
              <span>{error}</span>
              <button onClick={() => setError(null)} className="font-semibold text-violet-400">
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

/* Trasforma gli URL in link cliccabili: i link di firma V6 Sign che il bot
 * posta in chat (catena agente -> chief -> controparte) devono poter essere
 * aperti con un tap, non copiati a mano. */
function TestoConLink({ testo, mine, grande, evidenzia }: { testo: string; mine: boolean; grande?: boolean; evidenzia?: string[] }) {
  /* Lotto A (menzioni): spezzo su URL e su @Nome; se il nome dopo la @
   * corrisponde a un membro della chat lo evidenzio in viola. */
  const pezzi = useMemo(() => String(testo || '').split(/(https?:\/\/[^\s<>"']+|@[\w.\-']+)/g), [testo]);
  const nomi = evidenzia || [];
  return (
    <p className={`whitespace-pre-wrap break-words leading-snug ${grande ? 'text-[15px]' : ''}`}>
      {pezzi.map((p, i) =>
        /^https?:\/\//.test(p) ? (
          <a
            key={i}
            href={p}
            target="_blank"
            rel="noopener noreferrer"
            className={`underline ${mine ? 'text-white' : 'text-violet-700'}`}
          >
            {p.length > 64 ? p.slice(0, 61) + '…' : p}
          </a>
        ) : p.startsWith('@') && p.length > 1 ? (
          (() => {
            const senzaChiocciola = p.slice(1);
            const trovato = nomi.some((n) => n.toLowerCase() === senzaChiocciola.toLowerCase());
            return trovato ? (
              <mark key={i} className={`rounded px-0.5 ${mine ? 'bg-white/25 text-white' : 'bg-violet-200 text-violet-900'}`}>
                {p}
              </mark>
            ) : (
              <span key={i}>{p}</span>
            );
          })()
        ) : (
          <span key={i}>{p}</span>
        )
      )}
    </p>
  );
}

interface SidebarProps {
  tavoliAttiva?: boolean;
  onApriTavoli?: () => void;
  tavoli: RoomInfo[];
  standaloneRooms: RoomInfo[];
  /* Archivio + azioni a scorrimento sulle chat dirette. */
  archivio: string[];
  onArchivia: (id: string) => void;
  onRipristina: (id: string) => void;
  onEliminaChat: (id: string) => void;
  onNuovoGruppo?: () => void;
  activeRoomId: string | null;
  userId: string;
  pushState: 'off' | 'on' | 'blocked' | 'na';
  pushAvailable: boolean;
  rubricaAttiva: boolean;
  calendarioAttiva: boolean;
  kpiAttiva?: boolean;
  onApriKpi?: () => void;
  onApriRubrica: () => void;
  onApriCalendario: () => void;
  onApriRicerca: () => void;
  onApriDispositivi: () => void;
  onApriImpostazioni?: () => void;
  onApriProfilo?: () => void;
  /* Canale aziendale "Comunicazioni" (Lotto E): voce fissa in cima alle chat. */
  comunicazioni?: string;
  onEnablePush: () => void;
  open: boolean;
  onClose: () => void;
  onOpenRoom: (id: string) => void;
  onOpenTavolo: (id: string) => void;
  onLogout: () => void;
}

function Sidebar({
  tavoliAttiva,
  onApriTavoli,
  tavoli,
  standaloneRooms,
  archivio,
  onArchivia,
  onRipristina,
  onEliminaChat,
  onNuovoGruppo,
  activeRoomId,
  userId,
  pushState,
  pushAvailable,
  rubricaAttiva,
  calendarioAttiva,
  kpiAttiva,
  onApriKpi,
  onApriRubrica,
  onApriCalendario,
  onApriRicerca,
  onApriDispositivi,
  onApriImpostazioni,
  onApriProfilo,
  comunicazioni,
  onEnablePush,
  open,
  onClose,
  onOpenRoom,
  onOpenTavolo,
  onLogout,
}: SidebarProps) {
  /* Sezione archivio richiudibile (solo se c'e' qualcosa dentro). */
  const [archivioAperto, setArchivioAperto] = useState(false);
  const archiviate = new Set(archivio);
  const chatAttive = standaloneRooms.filter((r) => !archiviate.has(r.id));
  const chatArchiviate = standaloneRooms.filter((r) => archiviate.has(r.id));
  return (
    <>
      {open && <div className="fixed inset-0 z-30 bg-black/40 lg:hidden" onClick={onClose} />}
      <aside
        className={`fixed inset-y-0 left-0 z-40 flex w-72 flex-col bg-violet-950 transition-transform lg:static lg:translate-x-0 ${
          open ? 'translate-x-0' : '-translate-x-full'
        }`}
      >
        <div className="flex items-center gap-3 border-b border-white/10 px-5 py-4">
          <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-violet-600">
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
          {onApriTavoli && (
            <button
              onClick={onApriTavoli}
              className={`mb-3 flex w-full items-center gap-3 rounded-lg px-2.5 py-2.5 text-left text-sm transition hover:bg-white/10 ${
                tavoliAttiva ? 'bg-white/10 text-white' : 'text-white/80'
              }`}
            >
              <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-white/10 text-violet-400">
                <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M3 12l9-9 9 9M5 10v10h14V10" />
                </svg>
              </span>
              <span className="font-medium text-white">I tuoi tavoli</span>
            </button>
          )}
          <button
            onClick={onApriRubrica}
            className={`mb-3 flex w-full items-center gap-3 rounded-lg px-2.5 py-2.5 text-left text-sm transition hover:bg-white/10 ${
              rubricaAttiva ? 'bg-white/10 text-white' : 'text-white/80'
            }`}
          >
            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-white/10 text-violet-400">
              <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2">
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  d="M17 20h5v-2a3 3 0 00-5.356-1.857M17 20H7m10 0v-2c0-.656-.126-1.283-.356-1.857M7 20H2v-2a3 3 0 015.356-1.857M7 20v-2c0-.656.126-1.283.356-1.857m0 0a5.002 5.002 0 019.288 0M15 7a3 3 0 11-6 0 3 3 0 016 0zm6 3a2 2 0 11-4 0 2 2 0 014 0zM7 10a2 2 0 11-4 0 2 2 0 014 0z"
                />
              </svg>
            </span>
            <span className="font-medium text-white">Rubrica</span>
          </button>
          <button
            onClick={onApriCalendario}
            className={`mb-3 flex w-full items-center gap-3 rounded-lg px-2.5 py-2.5 text-left text-sm transition hover:bg-white/10 ${
              calendarioAttiva ? 'bg-white/10 text-white' : 'text-white/80'
            }`}
          >
            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-white/10 text-violet-400">
              <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2">
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  d="M8 7V3m8 4V3m-9 8h10M5 21h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z"
                />
              </svg>
            </span>
            <span className="font-medium text-white">Calendario</span>
          </button>
          {onApriKpi && (
            <button
              onClick={onApriKpi}
              className={`mb-3 flex w-full items-center gap-3 rounded-lg px-2.5 py-2.5 text-left text-sm transition hover:bg-white/10 ${
                kpiAttiva ? 'bg-white/10 text-white' : 'text-white/80'
              }`}
            >
              <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-white/10 text-violet-400">
                <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M3 3v18h18M7 15l4-4 3 3 5-6" />
                </svg>
              </span>
              <span className="font-medium text-white">Risultati</span>
            </button>
          )}
          <button
            onClick={onApriRicerca}
            className="mb-3 flex w-full items-center gap-3 rounded-lg px-2.5 py-2.5 text-left text-sm transition hover:bg-white/10 text-white/80"
          >
            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-white/10 text-violet-400">
              <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2">
                <path strokeLinecap="round" strokeLinejoin="round" d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" />
              </svg>
            </span>
            <span className="font-medium text-white">Cerca nei messaggi</span>
          </button>
          {onApriImpostazioni && (
            <button
              onClick={onApriImpostazioni}
              className="mb-3 flex w-full items-center gap-3 rounded-lg px-2.5 py-2.5 text-left text-sm transition hover:bg-white/10 text-white/80"
            >
              <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-white/10 text-violet-400">
                <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2">
                  <path
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    d="M10.325 4.317c.426-1.756 2.924-1.756 3.35 0a1.724 1.724 0 002.573 1.066c1.543-.94 3.31.826 2.37 2.37a1.724 1.724 0 001.065 2.572c1.756.426 1.756 2.924 0 3.35a1.724 1.724 0 00-1.066 2.573c.94 1.543-.826 3.31-2.37 2.37a1.724 1.724 0 00-2.572 1.065c-.426 1.756-2.924 1.756-3.35 0a1.724 1.724 0 00-2.573-1.066c-1.543.94-3.31-.826-2.37-2.37a1.724 1.724 0 00-1.065-2.572c-1.756-.426-1.756-2.924 0-3.35a1.724 1.724 0 001.066-2.573c-.94-1.543.826-3.31 2.37-2.37.996.608 2.296.07 2.572-1.065z"
                  />
                  <path strokeLinecap="round" strokeLinejoin="round" d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" />
                </svg>
              </span>
              <span className="font-medium text-white">Impostazioni</span>
            </button>
          )}
          {comunicazioni && (
            <button
              onClick={() => onOpenRoom(comunicazioni)}
              className="mb-3 flex w-full items-center gap-3 rounded-lg px-2.5 py-2.5 text-left text-sm transition hover:bg-white/10 text-white/80"
            >
              <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-white/10 text-violet-400">
                <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M11 5.882V19.24a1.76 1.76 0 01-3.417.592l-2.147-6.15M18 13a3 3 0 100-6M5.436 13.683A4.001 4.001 0 017 6h1.832c4.1 0 7.625-1.234 9.168-3v14c-1.543-1.766-5.067-3-9.168-3H7a3.988 3.988 0 01-1.564-.317z" />
                </svg>
              </span>
              <span className="font-medium text-white">Comunicazioni</span>
              <span className="ml-auto rounded-full bg-violet-600/30 px-1.5 py-0.5 text-[10px] font-semibold text-violet-300">Azienda</span>
            </button>
          )}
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
              <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-white/10 text-xs font-bold text-violet-400">
                {initials(`tavolo:${t.name}`)}
              </span>
              <span className="min-w-0">
                <span className="block truncate font-medium text-white">{t.name}</span>
                <span className="block text-[11px] text-white/40">{t.memberCount} membri</span>
              </span>
              {t.tipo === 'bianco' && (
                <span className="h-2 w-2 shrink-0 rounded-full bg-violet-700" title="Tavolo bianco" />
              )}
            </button>
          ))}

          {(chatAttive.length > 0 || chatArchiviate.length > 0 || onNuovoGruppo) && (
            <>
              <div className="flex items-center justify-between px-2 pb-2 pt-4">
                <span className="text-[11px] font-semibold uppercase tracking-wider text-white/40">Chat</span>
                {onNuovoGruppo && (
                  <button
                    onClick={onNuovoGruppo}
                    title="Nuovo gruppo con nome"
                    className="rounded-lg p-1 text-white/50 transition hover:bg-white/10 hover:text-white"
                  >
                    <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2">
                      <path strokeLinecap="round" strokeLinejoin="round" d="M12 5v14M5 12h14" />
                    </svg>
                  </button>
                )}
              </div>
              {chatAttive.map((r) => (
                <RigaSwip
                  key={r.id}
                  onDestra={() => onArchivia(r.id)}
                  onSinistra={() => onEliminaChat(r.id)}
                  sfondoDestra={
                    <span className="flex items-center gap-2 text-sm font-medium">
                      <IconaArchivio /> Archivia
                    </span>
                  }
                  sfondoSinistra={
                    <span className="flex items-center gap-2 text-sm font-medium">
                      <IconaElimina /> Elimina
                    </span>
                  }
                >
                  <button
                    onClick={() => onOpenRoom(r.id)}
                    className={`mb-0.5 flex w-full items-center gap-3 rounded-lg px-2.5 py-2.5 text-left text-sm transition hover:bg-white/10 ${
                      activeRoomId === r.id ? 'bg-white/10 text-white' : 'bg-violet-950 text-white/80'
                    }`}
                  >
                    <AvatarChatRiga room={r} />
                    <span className="truncate font-medium text-white">{r.name}</span>
                  </button>
                </RigaSwip>
              ))}
              {chatArchiviate.length > 0 && (
                <>
                  <button
                    onClick={() => setArchivioAperto((v) => !v)}
                    className="mt-1 flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-[11px] font-semibold uppercase tracking-wider text-white/40 transition hover:text-white/70"
                  >
                    <IconaArchivio className="h-3.5 w-3.5" />
                    Archivio ({chatArchiviate.length})
                    <svg
                      viewBox="0 0 24 24"
                      className={`ml-auto h-3.5 w-3.5 transition-transform ${archivioAperto ? 'rotate-180' : ''}`}
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2"
                    >
                      <path strokeLinecap="round" strokeLinejoin="round" d="M19 9l-7 7-7-7" />
                    </svg>
                  </button>
                  {archivioAperto &&
                    chatArchiviate.map((r) => (
                      <RigaSwip
                        key={r.id}
                        onDestra={() => onRipristina(r.id)}
                        sfondoDestra={
                          <span className="flex items-center gap-2 text-sm font-medium">
                            <IconaRipristina /> Riporta in elenco
                          </span>
                        }
                      >
                        <button
                          onClick={() => onOpenRoom(r.id)}
                          className="mb-0.5 flex w-full items-center gap-3 rounded-lg bg-violet-950 px-2.5 py-2.5 text-left text-sm text-white/50 transition hover:bg-white/10"
                        >
                          <AvatarChatRiga room={r} />
                          <span className="min-w-0 flex-1 truncate font-medium">{r.name}</span>
                          <span
                            role="button"
                            aria-label="Riporta in elenco"
                            title="Riporta in elenco"
                            onClick={(e) => {
                              e.stopPropagation();
                              onRipristina(r.id);
                            }}
                            className="shrink-0 rounded-lg p-1.5 text-white/40 transition hover:bg-white/10 hover:text-white"
                          >
                            <IconaRipristina className="h-4 w-4" />
                          </span>
                        </button>
                      </RigaSwip>
                    ))}
                </>
              )}
            </>
          )}
        </nav>

        {pushAvailable && pushState === 'off' && (
          <div className="px-4 pb-3">
            <button
              onClick={onEnablePush}
              className="w-full rounded-lg border border-violet-600/50 bg-violet-600/10 px-3 py-2.5 text-left text-xs text-white/80 transition hover:bg-violet-600/20"
            >
              <span className="block font-semibold text-violet-400">Attiva le notifiche</span>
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
            <button
              onClick={onApriProfilo}
              title="Il mio profilo"
              className="shrink-0 rounded-full transition hover:opacity-80"
            >
              <Avatar userId={userId} />
            </button>
            <div className="min-w-0 flex-1">
              <div className="truncate text-sm font-medium text-white">{displayName(userId)}</div>
              <div className="truncate text-[11px] text-white/40">{userId}</div>
            </div>
            <button
              onClick={onApriDispositivi}
              title="Dispositivi e sessioni"
              className="rounded-lg p-2 text-white/50 transition hover:bg-white/10 hover:text-white"
            >
              <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="2">
                <path strokeLinecap="round" strokeLinejoin="round" d="M12 15v2m-6 4h12a2 2 0 002-2v-6a2 2 0 00-2-2H6a2 2 0 00-2 2v6a2 2 0 002 2zm10-10V7a4 4 0 00-8 0v4h8z" />
              </svg>
            </button>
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
  rooms: Record<string, RoomInfo>;
  roomsOfSpace: RoomInfo[];
  chi: ChiSono | null;
  /* Lotto B/D: client Matrix per fase trattativa, task e documenti del tavolo. */
  client: V6ChatClient | null;
  onNuovoTavolo: () => void;
  onApriOrganizzazione: () => void;
  onOpenRoom: (id: string) => void;
  onOpenTavolo: (id: string | null) => void;
  onCreateChat: () => void;
  onOpenSidebar: () => void;
}

/* Chat attive = con attività negli ultimi 30 giorni; le altre restano visibili
 * come inattive (una trattativa si riapre, non si perde). */
const ATTIVA_ENTRO_MS = 30 * 24 * 60 * 60 * 1000;

function contiChat(tavolo: RoomInfo, rooms: Record<string, RoomInfo>) {
  const totali = tavolo.childIds.length;
  const attive = tavolo.childIds.filter((id) => {
    const r = rooms[id];
    return r && Date.now() - r.lastActivity < ATTIVA_ENTRO_MS;
  }).length;
  return { totali, attive };
}

function TavoliView({
  space,
  tavoli,
  rooms,
  roomsOfSpace,
  chi,
  client,
  onNuovoTavolo,
  onApriOrganizzazione,
  onOpenRoom,
  onOpenTavolo,
  onCreateChat,
  onOpenSidebar,
}: TavoliViewProps) {
  if (!space) {
    return (
      <div className="flex-1 overflow-y-auto p-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex min-w-0 items-center gap-1">
            <button onClick={onOpenSidebar} className="btn-ghost -ml-2 p-2 lg:hidden" title="Menu">
              <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="2">
                <path strokeLinecap="round" strokeLinejoin="round" d="M4 6h16M4 12h16M4 18h16" />
              </svg>
            </button>
            <h2 className="text-xl font-bold text-white">I tuoi tavoli</h2>
            <p className="mt-1 text-sm text-white/70">
              Ogni tavolo è un&apos;area di lavoro privata. Entra per vedere le chat di lavoro.
            </p>
          </div>
          <div className="flex items-center gap-2">
            {chi?.puoGestireRuoli && (
              <button onClick={onApriOrganizzazione} className="btn-ghost">
                <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M17 20h5v-2a3 3 0 00-5.356-1.857M17 20H7m10 0v-2c0-.656-.126-1.283-.356-1.857M7 20H2v-2a3 3 0 015.356-1.857M7 20v-2c0-.656.126-1.283.356-1.857m0 0a5.002 5.002 0 019.288 0M15 7a3 3 0 11-6 0 3 3 0 016 0zm6 3a2 2 0 11-4 0 2 2 0 014 0zM7 10a2 2 0 11-4 0 2 2 0 014 0z" />
                </svg>
                Organizzazione
              </button>
            )}
            {chi?.puoCreareTavolo && (
              <button onClick={onNuovoTavolo} className="btn-primary">
                <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M12 4v16m8-8H4" />
                </svg>
                Nuovo tavolo
              </button>
            )}
          </div>
        </div>
        {tavoli.length === 0 ? (
          <div className="card-surface mt-8 p-8 text-center">
            <p className="text-sm text-brand-muted">
              Non fai ancora parte di nessun tavolo. L&apos;amministratore ti inserirà: appena succede, il tavolo apparirà qui.
            </p>
          </div>
        ) : (
          <div className="mt-6 grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
            {tavoli.map((t) => (
              <CardTavolo key={t.id} tavolo={t} rooms={rooms} client={client} onOpenTavolo={onOpenTavolo} />
            ))}
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="flex-1 overflow-y-auto p-6">
      <div className="mb-2 flex items-center">
        <button onClick={onOpenSidebar} className="btn-ghost -ml-2 p-2 lg:hidden" title="Menu">
          <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="2">
            <path strokeLinecap="round" strokeLinejoin="round" d="M4 6h16M4 12h16M4 18h16" />
          </svg>
        </button>
        <button onClick={() => onOpenTavolo(null)} className="btn-ghost -ml-1 px-2">
          ← Tutti i tavoli
        </button>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="flex items-center gap-2 text-xl font-bold text-violet-900">
            {space.name}
            {space.tipo === 'bianco' && (
              <span className="rounded-full bg-violet-700/10 px-2.5 py-1 text-[11px] font-semibold text-violet-700">
                Tavolo bianco · controparte esterna
              </span>
            )}
          </h2>
          {space.topic && <p className="mt-0.5 text-sm text-brand-muted">{space.topic}</p>}
        </div>
        <button onClick={onCreateChat} className="btn-primary">
          <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2">
            <path strokeLinecap="round" strokeLinejoin="round" d="M12 4v16m8-8H4" />
          </svg>
          Nuova chat di lavoro
        </button>
      </div>

      {/* Lotto B: fase della trattativa + esito, task e azioni da fare. */}
      <PannelloFaseTask space={space} client={client} puoModificare={!!chi?.puoCreareTavolo} />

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
            <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-violet-600/10">
              <svg viewBox="0 0 24 24" className="h-5 w-5 text-violet-600" fill="none" stroke="currentColor" strokeWidth="2">
                <path strokeLinecap="round" strokeLinejoin="round" d="M8 12h.01M12 12h.01M16 12h.01M21 12c0 4.418-4.03 8-9 8a9.86 9.86 0 01-4.255-.949L3 20l1.395-3.72C3.512 15.042 3 13.574 3 12c0-4.418 4.03-8 9-8s9 3.582 9 8z" />
              </svg>
            </div>
            <div className="min-w-0 flex-1">
              <div className="truncate font-semibold text-violet-900">{r.name}</div>
              <div className="truncate text-xs text-brand-muted">{r.topic || 'Chat di lavoro'}</div>
            </div>
            <div className="text-right text-xs text-brand-muted">
              <div>{r.memberCount} membri</div>
            </div>
          </button>
        ))}
      </div>

      {/* Lotto D: documenti del tavolo (allegati e firme V6 Sign delle chat). */}
      <PannelloDocumenti chatFiglie={roomsOfSpace} client={client} onOpenRoom={onOpenRoom} />
    </div>
  );
}

/* ─── Lotto B/D: fase trattativa, task e documenti del tavolo ────────── */

type FaseTavolo = { fase: string; esito: string };

const FASI: Array<{ id: string; nome: string; classe: string }> = [
  { id: 'nuova', nome: 'Nuova', classe: 'bg-gray-100 text-gray-600' },
  { id: 'in_corso', nome: 'In corso', classe: 'bg-violet-100 text-violet-700' },
  { id: 'offerta', nome: 'Offerta inviata', classe: 'bg-amber-100 text-amber-700' },
  { id: 'chiusa', nome: 'Chiusa', classe: 'bg-gray-200 text-gray-700' },
];

/* Badge compatto della fase (card dell'elenco e dettaglio). */
function FaseBadge({ faseTavolo }: { faseTavolo: FaseTavolo | null }) {
  if (!faseTavolo || !faseTavolo.fase) return null;
  const def = FASI.find((f) => f.id === faseTavolo.fase);
  const esitoVinto = faseTavolo.esito === 'vinta';
  const esitoPerso = faseTavolo.esito === 'persa';
  if (esitoVinto || esitoPerso) {
    return (
      <span
        className={`rounded-full px-2.5 py-1 text-[10px] font-semibold ${
          esitoVinto ? 'bg-green-100 text-green-700' : 'bg-red-100 text-red-700'
        }`}
      >
        {esitoVinto ? '🏆 Vinta' : 'Persa'}
      </span>
    );
  }
  if (!def) return null;
  return <span className={`rounded-full px-2.5 py-1 text-[10px] font-semibold ${def.classe}`}>{def.nome}</span>;
}

/* Card di un tavolo nell'elenco: come prima, piu' il badge della fase
 * trattativa (caricato dallo stato it.v6.fase del tavolo). */
function CardTavolo({
  tavolo: t,
  rooms,
  client,
  onOpenTavolo,
}: {
  tavolo: RoomInfo;
  rooms: Record<string, RoomInfo>;
  client: V6ChatClient | null;
  onOpenTavolo: (id: string) => void;
}) {
  const [faseTavolo, setFaseTavolo] = useState<FaseTavolo | null>(null);

  useEffect(() => {
    let vivo = true;
    if (client) {
      client
        .leggiFaseTavolo(t.id)
        .then((f) => {
          if (vivo) setFaseTavolo(f);
        })
        .catch(() => undefined);
    }
    return () => {
      vivo = false;
    };
  }, [client, t.id]);

  const c = contiChat(t, rooms);
  const bianco = t.tipo === 'bianco';
  return (
    <button
      onClick={() => onOpenTavolo(t.id)}
      className={`card-surface p-5 text-left transition hover:shadow-hover ${bianco ? 'border-2 border-violet-700/40' : ''}`}
    >
      <div className="flex items-center gap-3">
        <div
          className={`flex h-10 w-10 items-center justify-center rounded-xl text-sm font-bold text-violet-400 ${
            bianco ? 'bg-violet-700' : 'bg-violet-900'
          }`}
        >
          {initials(`tavolo:${t.name}`)}
        </div>
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <span className="truncate font-semibold text-violet-900">{t.name}</span>
            {bianco && (
              <span className="shrink-0 rounded-full bg-violet-700/10 px-2 py-0.5 text-[10px] font-semibold text-violet-700">
                Tavolo bianco
              </span>
            )}
          </div>
          <div className="text-xs text-brand-muted">{t.memberCount} membri</div>
        </div>
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-2 text-xs">
        <span className="rounded-full bg-violet-900/5 px-2.5 py-1 font-medium text-violet-900">
          {c.totali} {c.totali === 1 ? 'chat' : 'chat'}
        </span>
        {c.totali > 0 && (
          <span
            className={`rounded-full px-2.5 py-1 font-medium ${
              c.attive > 0 ? 'bg-green-50 text-green-700' : 'bg-gray-100 text-gray-500'
            }`}
          >
            {c.attive > 0 ? `${c.attive} attive` : 'inattivo'}
          </span>
        )}
        <FaseBadge faseTavolo={faseTavolo} />
      </div>
      {t.topic && <p className="mt-3 line-clamp-2 text-sm text-brand-muted">{t.topic}</p>}
    </button>
  );
}

/* Pannello del dettaglio tavolo: selettore di fase (chips) + esito
 * Vinta/Persa per chi puo' creare tavoli, e la lista delle azioni da fare
 * (task), importabili dal debrief del bot. */
function PannelloFaseTask({
  space,
  client,
  puoModificare,
}: {
  space: RoomInfo;
  client: V6ChatClient | null;
  puoModificare: boolean;
}) {
  const [faseTavolo, setFaseTavolo] = useState<FaseTavolo | null>(null);
  const [tasks, setTasks] = useState<Array<{ id: string; testo: string; assegnatoA: string; fatta: boolean; da: string }>>([]);
  const [nuovoTask, setNuovoTask] = useState('');
  const [caricati, setCaricati] = useState(false);
  const [nota, setNota] = useState<string | null>(null);

  const ricarica = useCallback(async () => {
    if (!client) return;
    const [f, t] = await Promise.all([
      client.leggiFaseTavolo(space.id).catch(() => null),
      client.leggiTask(space.id).catch(() => []),
    ]);
    setFaseTavolo(f);
    setTasks(t || []);
    setCaricati(true);
  }, [client, space.id]);

  useEffect(() => {
    void ricarica();
  }, [ricarica]);

  async function impostaFase(fase: string) {
    if (!client || !puoModificare) return;
    /* Cambiare fase azzera l'esito, se non e' la stessa fase. */
    const esito = fase === faseTavolo?.fase ? faseTavolo.esito : '';
    setFaseTavolo({ fase, esito });
    try {
      await client.impostaFaseTavolo(space.id, fase, esito);
    } catch {
      setNota('Fase non aggiornata: serve essere il creatore o moderatore del tavolo');
      void ricarica();
    }
  }

  async function impostaEsito(esito: string) {
    if (!client || !puoModificare) return;
    const nuovo = faseTavolo?.esito === esito ? '' : esito;
    setFaseTavolo({ fase: faseTavolo?.fase || 'in_corso', esito: nuovo });
    try {
      await client.impostaFaseTavolo(space.id, faseTavolo?.fase || 'in_corso', nuovo);
    } catch {
      setNota('Esito non aggiornato: serve essere il creatore o moderatore del tavolo');
      void ricarica();
    }
  }

  async function aggiungiTask() {
    const testo = nuovoTask.trim();
    if (!client || !testo) return;
    setNuovoTask('');
    try {
      await client.scriviTask(space.id, `task-${Date.now().toString(36)}`, { testo, assegnatoA: '', fatta: false });
      await ricarica();
    } catch {
      setNota('Task non aggiunto: riprova');
    }
  }

  async function toggleTask(id: string, fatta: boolean, testo: string, assegnatoA: string) {
    if (!client) return;
    setTasks((prev) => prev.map((t) => (t.id === id ? { ...t, fatta } : t)));
    try {
      await client.scriviTask(space.id, id, { testo, assegnatoA, fatta });
    } catch {
      void ricarica();
    }
  }

  async function rimuoviTask(id: string) {
    if (!client) return;
    setTasks((prev) => prev.filter((t) => t.id !== id));
    try {
      await client.cancellaTask(space.id, id);
    } catch {
      void ricarica();
    }
  }

  /* Importa le azioni dal debrief: cerca l'ultimo debrief nelle chat del
   * tavolo e trasforma le righe della sezione "azioni:" in task. */
  async function importaDalDebrief() {
    if (!client) return;
    setNota(null);
    const figlie = space.childIds || [];
    let trovato: { testo: string; ts: number } | null = null;
    for (const roomId of figlie) {
      try {
        const msgs = await client.getMessages(roomId, 60);
        for (let i = msgs.length - 1; i >= 0; i--) {
          if (msgs[i].tipo === 'debrief' && msgs[i].body) {
            if (!trovato || msgs[i].ts > trovato.ts) trovato = { testo: msgs[i].body, ts: msgs[i].ts };
            break;
          }
        }
      } catch {
        /* chat non leggibile: si prosegue con le altre */
      }
    }
    const azioni = trovato ? estraiAzioniDebrief(trovato.testo) : [];
    if (azioni.length === 0) {
      setNota('Nessuna azione trovata nel debrief: la sezione "azioni:" e\u0300 vuota o assente.');
      return;
    }
    try {
      for (const a of azioni) {
        await client.scriviTask(space.id, `task-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`, {
          testo: a.testo,
          assegnatoA: a.assegnatoA,
          fatta: false,
        });
      }
      await ricarica();
      setNota(`${azioni.length} azion${azioni.length === 1 ? 'e importata' : 'i importate'} dal debrief.`);
    } catch {
      setNota('Importazione non riuscita: riprova');
    }
  }

  const aperte = tasks.filter((t) => !t.fatta).length;
  return (
    <div className="card-surface mt-4 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-bold text-violet-900">Fase della trattativa</h3>
        {puoModificare && (
          <div className="flex items-center gap-1.5">
            <button
              onClick={() => impostaEsito('vinta')}
              className={`rounded-full px-2.5 py-1 text-[11px] font-semibold transition ${
                faseTavolo?.esito === 'vinta' ? 'bg-green-600 text-white' : 'bg-green-50 text-green-700 hover:bg-green-100'
              }`}
              title="Segna la trattativa come vinta (vale per i KPI)"
            >
              🏆 Vinta
            </button>
            <button
              onClick={() => impostaEsito('persa')}
              className={`rounded-full px-2.5 py-1 text-[11px] font-semibold transition ${
                faseTavolo?.esito === 'persa' ? 'bg-red-600 text-white' : 'bg-red-50 text-red-700 hover:bg-red-100'
              }`}
              title="Segna la trattativa come persa"
            >
              Persa
            </button>
          </div>
        )}
      </div>
      <div className="mt-2 flex flex-wrap gap-1.5">
        {FASI.map((f) => {
          const attiva = faseTavolo?.fase === f.id;
          const cliccabile = puoModificare && faseTavolo?.esito !== 'vinta' && faseTavolo?.esito !== 'persa';
          return (
            <button
              key={f.id}
              onClick={() => cliccabile && impostaFase(f.id)}
              disabled={!cliccabile}
              className={`rounded-full px-3 py-1 text-xs font-semibold transition ${
                attiva ? f.classe + ' ring-2 ring-violet-500/40' : 'bg-gray-50 text-gray-500'
              } ${cliccabile ? 'hover:bg-violet-100' : 'cursor-default'}`}
            >
              {f.nome}
            </button>
          );
        })}
        {!faseTavolo?.fase && <span className="px-2 py-1 text-xs text-brand-muted">Fase non ancora impostata</span>}
      </div>

      <div className="mt-5 border-t border-brand-border pt-4">
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-bold text-violet-900">
            Azioni da fare{' '}
            {tasks.length > 0 && <span className="text-xs font-medium text-brand-muted">({aperte} da fare)</span>}
          </h3>
          {client && (
            <button onClick={() => void importaDalDebrief()} className="btn-ghost px-2.5 py-1.5 text-xs" title="Prende le azioni dalla sezione del debrief del bot">
              📋 Importa dal debrief
            </button>
          )}
        </div>
        <div className="mt-2 flex gap-2">
          <input
            type="text"
            className="input-field flex-1"
            placeholder="Nuova azione (es. inviare il contratto revisionato)…"
            value={nuovoTask}
            maxLength={140}
            onChange={(e) => setNuovoTask(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') void aggiungiTask();
            }}
          />
          <button onClick={() => void aggiungiTask()} disabled={!nuovoTask.trim()} className="btn-primary px-3 text-sm">
            Aggiungi
          </button>
        </div>
        {nota && <p className="mt-2 text-xs text-amber-700">{nota}</p>}
        <div className="mt-2 space-y-1">
          {caricati && tasks.length === 0 && (
            <p className="py-2 text-xs text-brand-muted">
              Nessuna azione: aggiungine una o importale dal debrief della call.
            </p>
          )}
          {tasks.map((t) => (
            <div
              key={t.id}
              className="group flex items-center gap-2.5 rounded-lg px-2 py-1.5 transition hover:bg-violet-50"
            >
              <input
                type="checkbox"
                className="h-4 w-4 shrink-0 accent-violet-600"
                checked={t.fatta}
                onChange={(e) => void toggleTask(t.id, e.target.checked, t.testo, t.assegnatoA)}
              />
              <span className={`min-w-0 flex-1 truncate text-sm ${t.fatta ? 'text-brand-muted line-through' : 'text-brand-text'}`}>
                {t.testo}
                {t.assegnatoA && <span className="ml-1.5 text-xs text-violet-600">@{displayName(t.assegnatoA)}</span>}
              </span>
              <button
                onClick={() => void rimuoviTask(t.id)}
                className="shrink-0 rounded px-1.5 text-xs text-brand-muted opacity-0 transition hover:text-red-600 group-hover:opacity-100"
                title="Rimuovi"
              >
                🗑
              </button>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

/* Estrae le azioni dal testo di un debrief: dalla riga "azioni:" (o
 * "azioni da fare:") in poi, ogni riga con bullet/diviso e\u0300 un'azione;
 * se c'e' una "@nome" diventa l'assegnatario. Tollerante ai formati. */
export function estraiAzioniDebrief(testo: string): Array<{ testo: string; assegnatoA: string }> {
  const righe = String(testo || '').split('\n');
  let dentro = false;
  const azioni: Array<{ testo: string; assegnatoA: string }> = [];
  for (const riga of righe) {
    const t = riga.trim();
    if (/^azion[ei][^:]*:/i.test(t)) {
      dentro = true;
      const resto = t.replace(/^azion[ei][^:]*:/i, '').trim();
      if (resto) azioni.push(pulisciAzione(resto));
      continue;
    }
    if (dentro) {
      /* Nuova sezione (riga che finisce con ':') = fine azioni. */
      if (/^[^•\-*\d].*:$/.test(t) && !/^azion/i.test(t)) break;
      if (!t) continue;
      if (/^[•\-*]|\d+[.)]/.test(t)) azioni.push(pulisciAzione(t));
    }
  }
  return azioni.filter((a) => a.testo.length > 2).slice(0, 12);
}

function pulisciAzione(riga: string): { testo: string; assegnatoA: string } {
  let t = riga.replace(/^[•\-*]\s*|\d+[.)]\s*/g, '').trim();
  let assegnatoA = '';
  const m = t.match(/@([\w.\-']+)/);
  if (m) {
    assegnatoA = `@${m[1]}`;
    t = t.replace(/@[\w.\-']+/, '').replace(/\s{2,}/g, ' ').trim();
  }
  return { testo: t.replace(/[-–—]\s*$/, '').trim(), assegnatoA };
}

/* Pannello documenti del tavolo: allegati e firme V6 Sign di tutte le chat
 * del tavolo, in un unico elenco (prima erano sparsi nelle conversazioni). */
function PannelloDocumenti({
  chatFiglie,
  client,
  onOpenRoom,
}: {
  chatFiglie: RoomInfo[];
  client: V6ChatClient | null;
  onOpenRoom: (id: string) => void;
}) {
  const [docs, setDocs] = useState<Array<{ roomId: string; nome: string; tipo: 'allegato' | 'firma'; ts: number }> | null>(null);

  useEffect(() => {
    let vivo = true;
    if (!client || chatFiglie.length === 0) {
      setDocs([]);
      return () => {
        vivo = false;
      };
    }
    Promise.all(
      chatFiglie.map(async (r) => {
        try {
          const msgs = await client.getMessages(r.id, 60);
          const trovati: Array<{ roomId: string; nome: string; tipo: 'allegato' | 'firma'; ts: number }> = [];
          for (const m of msgs) {
            if (m.allegato && m.allegato.url) {
              trovati.push({ roomId: r.id, nome: m.allegato.nome, tipo: 'allegato', ts: m.ts });
            } else if (m.body && /https?:\/\/\S*v6sign|\/firma\//i.test(m.body)) {
              const link = m.body.match(/https?:\/\/\S+/)?.[0] || 'Firma V6 Sign';
              trovati.push({ roomId: r.id, nome: `✍️ ${link}`, tipo: 'firma', ts: m.ts });
            }
          }
          return trovati;
        } catch {
          return [];
        }
      }),
    ).then((gruppi) => {
      if (!vivo) return;
      setDocs(gruppi.flat().sort((a, b) => b.ts - a.ts));
    });
    return () => {
      vivo = false;
    };
  }, [client, chatFiglie]);

  const nomeChat = (roomId: string) => chatFiglie.find((r) => r.id === roomId)?.name || 'Chat';
  return (
    <div className="card-surface mt-4 p-4">
      <h3 className="text-sm font-bold text-violet-900">Documenti del tavolo</h3>
      <p className="mt-0.5 text-xs text-brand-muted">Allegati e firme V6 Sign di tutte le chat, in un posto solo.</p>
      {!docs && <p className="mt-3 text-xs text-brand-muted">Cerco i documenti…</p>}
      {docs && docs.length === 0 && (
        <p className="mt-3 text-xs text-brand-muted">Nessun documento ancora: allega un file o firma un debrief nelle chat.</p>
      )}
      {docs && docs.length > 0 && (
        <div className="mt-3 space-y-1">
          {docs.slice(0, 20).map((d, i) => (
            <button
              key={`${d.roomId}-${i}`}
              onClick={() => onOpenRoom(d.roomId)}
              className="flex w-full items-center gap-2.5 rounded-lg px-2 py-2 text-left transition hover:bg-violet-50"
            >
              <span className="shrink-0 text-base">{d.tipo === 'firma' ? '✍️' : '📄'}</span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-medium text-violet-900">{d.nome}</span>
                <span className="block truncate text-[11px] text-brand-muted">
                  {nomeChat(d.roomId)} · {new Date(d.ts).toLocaleDateString('it-IT', { day: '2-digit', month: 'short' })}
                </span>
              </span>
              <span className="shrink-0 text-xs text-violet-600">Apri →</span>
            </button>
          ))}
        </div>
      )}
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
  onSend: (body: string, replyTo?: string) => Promise<void>;
  gateDebrief: boolean;
  debriefInCorso: boolean;
  onProgramma: () => void;
  /* Debrief guidato: bottone nell'header, stato di avvio, annullamento
   * dell'intervista e apertura del modulo di correzione. */
  onDebriefGuidato: () => void;
  debriefGuidatoInCorso: boolean;
  onAnnullaGuidato: () => void;
  onCorreggiDebrief: () => void;
  /* Chiamata WebRTC interna: solo nelle chat 1:1 (una controparte per volta,
   * come WhatsApp). */
  puoChiamare: boolean;
  chiamataStato: 'in-corso' | 'in-arrivo' | 'attiva' | null;
  durataChiamata: number | null;
  onChiama: (peer: string) => void;
  onRiattacca: () => void;
  onAllega: (file: File) => Promise<void>;
  onScaricaAllegato: (m: ChatMessage) => void;
  onPreparaDebrief: () => void;
  /* Livello enterprise: typing/visto, mute, vocale, rispondi, reazioni,
   * modifica/cancella, export PDF, messaggio programmato, firma del debrief. */
  scrivendo: string[] | null;
  visto: boolean;
  muto: boolean;
  onMuto: (muto: boolean) => void;
  onTyping: () => void;
  onModifica: (eventId: string, testo: string) => Promise<void>;
  onCancella: (m: ChatMessage) => void;
  onReagisci: (m: ChatMessage, emoji: string) => void;
  onInviaVocale: (blob: Blob, durataSec: number) => Promise<void>;
  onEsporta: () => void;
  onProgrammaMessaggio: (testo: string, quando: number) => Promise<boolean>;
  onFirmaSign: (m: ChatMessage) => void;
  /* Potere di firma dell'azienda (null = da caricare: mostro il pulsante
   * comunque, il server decide). */
  firmaAbilitata: boolean | null;
  onFirmaAllegato: (m: ChatMessage) => void;
  risolutoreUrl: (mxc: string) => Promise<string>;
  /* Lotto A-E + F: fissati, inoltra, sondaggi, riassunto AI, allegati
   * riservati, canale in sola lettura (Comunicazioni), esportazione. */
  fissati: string[];
  onFissa: (m: ChatMessage) => void;
  onInoltra: (m: ChatMessage) => void;
  onSondaggio: () => void;
  onRiassunto: () => void;
  riassuntoInCorso: boolean;
  solaLettura: boolean;
  onAllegaRiservato: (file: File, passphrase: string) => Promise<void> | void;
  onVotaSondaggio: (m: ChatMessage, opzione: string) => void;
  onMenuAiuto: (m: ChatMessage, voce: { id: string; titolo: string }) => void;
  nascondiExport?: boolean;
}

const EMOJI_RAPIDI = ['👍', '❤️', '🎉'];

/* "Visto": qualcun altro ha una ricevuta di lettura successiva al mio
 * ultimo messaggio (dalle ricevute effimere raccolte dal sync). */
function calcolaVisto(
  messages: ChatMessage[],
  lettureRoom: Record<string, number> | undefined,
  currentUserId: string,
): boolean {
  if (!lettureRoom) return false;
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m.sender !== currentUserId || m.pending) continue;
    for (const ts of Object.values(lettureRoom)) {
      if (ts >= m.ts) return true;
    }
    return false;
  }
  return false;
}

/* Bolla audio riproducibile: risolve l'URL mxc col token (media autenticato)
 * e monta un <audio controls> nativo, come i vocali di WhatsApp. */
function AudioBolla({ mxc, risolutoreUrl }: { mxc: string; risolutoreUrl: (mxc: string) => Promise<string> }) {
  const [url, setUrl] = useState<string | null>(null);
  const [errore, setErrore] = useState(false);
  useEffect(() => {
    let vivo = true;
    setErrore(false);
    risolutoreUrl(mxc)
      .then((u) => {
        if (vivo) setUrl(u);
      })
      .catch(() => {
        if (vivo) setErrore(true);
      });
    return () => {
      vivo = false;
    };
  }, [mxc, risolutoreUrl]);
  if (errore) return <p className="text-xs text-brand-muted">Vocale non riproducibile: tocca per scaricare.</p>;
  if (!url) return <p className="text-xs text-brand-muted">Carico il vocale…</p>;
  return <audio controls src={url} className="h-9 w-52 max-w-full" preload="metadata" />;
}

/* Barra azioni sotto ogni messaggio: rispondi, emoji rapidi, e sui propri
 * anche modifica e cancella. Piccola e discreta, sempre raggiungibile. */
function AzioniMessaggio({
  m,
  mine,
  fissato,
  onFissa,
  onInoltra,
  onReagisci,
  onRispondi,
  onModifica,
  onCancella,
}: {
  m: ChatMessage;
  mine: boolean;
  fissato: boolean;
  onFissa: (m: ChatMessage) => void;
  onInoltra: (m: ChatMessage) => void;
  onReagisci: (m: ChatMessage, emoji: string) => void;
  onRispondi: (m: ChatMessage) => void;
  onModifica: (m: ChatMessage) => void;
  onCancella: (m: ChatMessage) => void;
}) {
  return (
    <div className={`mt-0.5 flex items-center gap-0.5 ${mine ? 'justify-end pr-1' : 'pl-9'} text-[11px] text-brand-muted`}>
      {EMOJI_RAPIDI.map((e) => (
        <button key={e} onClick={() => onReagisci(m, e)} className="rounded px-1 py-0.5 transition hover:bg-violet-900/5" title={`Reagisci con ${e}`}>
          {e}
        </button>
      ))}
      <button onClick={() => onRispondi(m)} className="rounded px-1 py-0.5 transition hover:bg-violet-900/5" title="Rispondi">
        ↩
      </button>
      {/* Lotto A: fissa in cima alla chat e inoltra in un'altra chat. */}
      <button
        onClick={() => onFissa(m)}
        className={`rounded px-1 py-0.5 transition hover:bg-violet-900/5 ${fissato ? 'text-violet-600' : ''}`}
        title={fissato ? 'Togli dalla barra fissa' : 'Fissa in cima alla chat'}
      >
        📌
      </button>
      <button onClick={() => onInoltra(m)} className="rounded px-1 py-0.5 transition hover:bg-violet-900/5" title="Inoltra in un'altra chat">
        ➦
      </button>
      {mine && !m.pending && (
        <>
          <button onClick={() => onModifica(m)} className="rounded px-1 py-0.5 transition hover:bg-violet-900/5" title="Modifica">
            ✏️
          </button>
          <button
            onClick={() => {
              conferma({
                titolo: 'Cancellare il messaggio?',
                testo: 'Il messaggio verrà cancellato per tutti i partecipanti.',
                conferma: 'Cancella',
                pericoloso: true,
              }).then((si) => {
                if (si) onCancella(m);
              });
            }}
            className="rounded px-1 py-0.5 transition hover:bg-red-50"
            title="Cancella"
          >
            🗑
          </button>
        </>
      )}
    </div>
  );
}


/* Gate del debrief: dopo quanti messaggi senza debrief la chat lo propone. */
const SOGLIA_DEBRIEF = 40;

function ChatView({
  room,
  messages,
  loading,
  currentUserId,
  bottomRef,
  onOpenSidebar,
  onSend,
  gateDebrief,
  debriefInCorso,
  onProgramma,
  onDebriefGuidato,
  debriefGuidatoInCorso,
  onAnnullaGuidato,
  onCorreggiDebrief,
  puoChiamare,
  chiamataStato,
  durataChiamata,
  onChiama,
  onRiattacca,
  onAllega,
  onScaricaAllegato,
  onPreparaDebrief,
  scrivendo,
  visto,
  muto,
  onMuto,
  onTyping,
  onModifica,
  onCancella,
  onReagisci,
  onInviaVocale,
  onEsporta,
  onProgrammaMessaggio,
  onFirmaSign,
  firmaAbilitata,
  onFirmaAllegato,
  risolutoreUrl,
  fissati,
  onFissa,
  onInoltra,
  onSondaggio,
  onRiassunto,
  riassuntoInCorso,
  solaLettura,
  onAllegaRiservato,
  onVotaSondaggio,
  onMenuAiuto,
  nascondiExport,
}: ChatViewProps) {
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [gateIgnorato, setGateIgnorato] = useState(false);
  const [allegando, setAllegando] = useState(false);
  const [rispostaA, setRispostaA] = useState<ChatMessage | null>(null);
  const [inModifica, setInModifica] = useState<ChatMessage | null>(null);
  const [programmaAperto, setProgrammaAperto] = useState(false);
  const [registrando, setRegistrando] = useState(-1);
  /* Lotto A-E + S2: allegato riservato (file + passphrase) e menzioni. */
  const [riservatoAperto, setRiservatoAperto] = useState(false);
  const [menzioneAperta, setMenzioneAperta] = useState(false);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const campoRef = useRef<HTMLTextAreaElement | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const pezziRef = useRef<Blob[]>([]);
  const secRef = useRef(0);
  const recTimerRef = useRef(0);
  const annullaRef = useRef(false);

  /* Il campo di scrittura cresce con il testo (stile WhatsApp): parte da una
   * riga alta e comoda da toccare e si allarga fino a ~6 righe, poi scorre. */
  useEffect(() => {
    const el = campoRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = Math.min(el.scrollHeight, 140) + 'px';
  }, [draft, inModifica]);

  async function allega(file: File | null) {
    if (!file || allegando) return;
    setAllegando(true);
    await onAllega(file);
    setAllegando(false);
    if (fileRef.current) fileRef.current.value = '';
  }

  /* Messaggio vocale: MediaRecorder con fallback webm/mp4, timer rosso,
   * stop -> invio (annulla scarta il blob). */
  async function avviaRegistrazione() {
    if (registrando >= 0) return;
    try {
      const flusso = await navigator.mediaDevices.getUserMedia({ audio: true });
      const tipo = MediaRecorder.isTypeSupported('audio/webm') ? 'audio/webm' : 'audio/mp4';
      const rec = new MediaRecorder(flusso, { mimeType: tipo });
      pezziRef.current = [];
      annullaRef.current = false;
      secRef.current = 0;
      rec.ondataavailable = (e) => {
        if (e.data.size) pezziRef.current.push(e.data);
      };
      rec.onstop = () => {
        window.clearInterval(recTimerRef.current);
        flusso.getTracks().forEach((t) => t.stop());
        setRegistrando(-1);
        if (annullaRef.current) return;
        const blob = new Blob(pezziRef.current, { type: tipo });
        if (blob.size > 1000 && secRef.current >= 1) {
          void onInviaVocale(blob, secRef.current);
        }
      };
      rec.start();
      recorderRef.current = rec;
      setRegistrando(0);
      recTimerRef.current = window.setInterval(() => {
        secRef.current += 1;
        setRegistrando(secRef.current);
      }, 1000);
    } catch {
      /* microfono negato: niente vocale, la chat continua a funzionare */
    }
  }

  function fermaRegistrazione(invia: boolean) {
    annullaRef.current = !invia;
    const rec = recorderRef.current;
    recorderRef.current = null;
    if (!rec) return;
    if (rec.state !== 'inactive') rec.stop();
  }

  /* Gate 1 — discussione ricca: quanti messaggi normali dall'ultimo debrief. */
  const dallUltimoDebrief = useMemo(() => {
    let ultimo = -1;
    for (let i = messages.length - 1; i >= 0; i--) {
      if (messages[i].tipo === 'debrief') {
        ultimo = i;
        break;
      }
    }
    return messages.slice(ultimo + 1).filter((m) => !m.tipo || m.tipo === 'normale').length;
  }, [messages]);

  /* Gate 3 — il bot ha ricordato il debrief della call (fine + 30 min):
   * dal fondo, appena si trova un debrief la proposta è già soddisfatta. */
  const promemoriaAperto = useMemo(() => {
    for (let i = messages.length - 1; i >= 0; i--) {
      const m = messages[i];
      if (m.tipo === 'debrief') return false;
      if (m.tipo === 'call' && m.azione === 'promemoria-debrief') return true;
    }
    return false;
  }, [messages]);

  useEffect(() => {
    setGateIgnorato(false);
  }, [messages.length, room.id]);
  const mostraGate = !gateIgnorato && (gateDebrief || promemoriaAperto || dallUltimoDebrief >= SOGLIA_DEBRIEF);

  /* L'altro membro della chat 1:1 (destinatario della chiamata WebRTC). */
  const peer = useMemo(() => {
    if (!puoChiamare || !room.membri) return null;
    return room.membri.find((m) => m !== currentUserId) || null;
  }, [puoChiamare, room.membri, currentUserId]);

  const durataFormattata = durataChiamata === null ? '' : `${Math.floor(durataChiamata / 60)}:${String(durataChiamata % 60).padStart(2, '0')}`;

  /* Lotto A: barra fissati — il primo messaggio fissato della chat. */
  const primoFissato = useMemo(() => messages.find((m) => fissati.includes(m.id)) || null, [messages, fissati]);
  /* Lotto A: nomi dei membri per l'evidenziazione delle menzioni. */
  const nomiMembri = useMemo(() => (room.membri || []).map(displayName), [room.membri]);
  /* Menzioni: se il draft finisce con '@' propongo i membri della chat. */
  const suggerimenti = useMemo(() => {
    if (!draft.endsWith('@')) return [];
    const base = nomiMembri.filter((n) => n && n.length > 1);
    return base.slice(0, 6);
  }, [draft, nomiMembri]);

  function inserisciMenzione(nome: string) {
    setDraft((d) => `${d}@${nome} `);
    setMenzioneAperta(false);
  }

  async function send() {
    if (!draft.trim() || sending) return;
    const body = draft;
    setDraft('');
    setSending(true);
    if (inModifica) {
      const obiettivo = inModifica;
      setInModifica(null);
      await onModifica(obiettivo.id, body);
    } else {
      const quota = rispostaA;
      setRispostaA(null);
      await onSend(body, quota?.id);
    }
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
          <h1 className="truncate text-base font-bold text-violet-900">{room.name}</h1>
          <p className="truncate text-xs text-brand-muted">
            {scrivendo && scrivendo.length > 0 ? (
              <span className="font-medium text-violet-600">
                {scrivendo.length === 1 ? `${displayName(scrivendo[0])} sta scrivendo…` : `${scrivendo.length} persone stanno scrivendo…`}
              </span>
            ) : (
              <>
                {room.memberCount} partecipanti{room.topic ? ` · ${room.topic}` : ''}
              </>
            )}
          </p>
        </div>
        <button
          onClick={() => onMuto(!muto)}
          className="btn-ghost shrink-0 p-2"
          title={muto ? 'Notifiche silenziate per questa chat: riattiva' : 'Silenzia le notifiche di questa chat'}
        >
          {muto ? (
            <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="2">
              <path strokeLinecap="round" strokeLinejoin="round" d="M13.875 18.825A10.05 10.05 0 0112 19c-4.478 0-8.268-2.943-9.543-7a9.97 9.97 0 011.563-3.029m5.858.908a3 3 0 114.243 4.243M9.878 9.878l4.242 4.242M9.88 9.88l-3.29-3.29m7.532 7.532l3.29 3.29M3 3l3.59 3.59m0 0A9.953 9.953 0 0112 5c4.478 0 8.268 2.943 9.543 7a10.025 10.025 0 01-4.132 5.411m0 0L21 21" />
            </svg>
          ) : (
            <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="2">
              <path strokeLinecap="round" strokeLinejoin="round" d="M15 17h5l-1.405-1.405A2.032 2.032 0 0118 14.158V11a6.002 6.002 0 00-4-5.659V5a2 2 0 10-4 0v.341C7.67 6.165 6 8.388 6 11v3.159c0 .538-.214 1.055-.595 1.436L4 17h5m6 0v1a3 3 0 11-6 0v-1m6 0H9" />
            </svg>
          )}
        </button>
        {room.encrypted && (
          <span className="rounded-full bg-amber-100 px-2.5 py-1 text-[11px] font-medium text-amber-700">Cifrata</span>
        )}
        {chiamataStato === 'attiva' && (
          <button
            onClick={onRiattacca}
            className="flex shrink-0 items-center gap-2 rounded-lg bg-red-600 px-2.5 py-1.5 text-xs font-semibold text-white transition hover:bg-red-700"
            title="Chiamata in corso: premi per riattaccare"
          >
            <span className="h-2 w-2 animate-pulse rounded-full bg-white" />
            {durataFormattata}
            · Riattacca
          </button>
        )}
        {chiamataStato === 'in-corso' && (
          <button
            onClick={onRiattacca}
            className="btn-ghost shrink-0 px-2.5 py-1.5 text-xs"
            title="Chiamo: premi per annullare"
          >
            Chiamo… · Annulla
          </button>
        )}
        {!chiamataStato && (
          <>
            <button
              onClick={onProgramma}
              className="btn-ghost shrink-0 px-2 py-1.5 text-xs sm:px-2.5"
              title="Programma una call Meet: il bot la annuncia e ricorda il debrief"
            >
              <span aria-hidden>📅</span>
              <span className="ml-1 hidden sm:inline">Programma</span>
            </button>
            {puoChiamare && peer && (
              <button
                onClick={() => onChiama(peer)}
                className="btn-ghost shrink-0 px-2 py-1.5 text-xs sm:px-2.5"
                title="Chiama con l'audio interno all'app (solo chat 1:1)"
              >
                <span aria-hidden>📞</span>
                <span className="ml-1 hidden sm:inline">Chiama</span>
              </button>
            )}
          </>
        )}
        {!solaLettura && (
          <button
            onClick={onRiassunto}
            disabled={riassuntoInCorso}
            className="btn-ghost shrink-0 px-2 py-1.5 text-xs sm:px-2.5"
            title="Riassunto AI: cosa e' stato detto finora, lo scrive il bot in chat"
          >
            <span aria-hidden>✨</span>
            <span className="ml-1 hidden sm:inline">{riassuntoInCorso ? 'Riassumo…' : 'Riassunto'}</span>
          </button>
        )}
        {!solaLettura && (
          <button
            onClick={onSondaggio}
            className="btn-ghost shrink-0 px-2 py-1.5 text-xs sm:px-2.5"
            title="Crea un sondaggio per decidere insieme"
          >
            <span aria-hidden>📊</span>
            <span className="ml-1 hidden sm:inline">Sondaggio</span>
          </button>
        )}
        {!solaLettura && (
          <button
            onClick={onDebriefGuidato}
            disabled={debriefGuidatoInCorso}
            className="btn-ghost shrink-0 px-2 py-1.5 text-xs sm:px-2.5"
            title="Debrief guidato: il bot fa le domande e prepara il documento, anche per riunioni fatte fuori da V6 Chat"
          >
            <span aria-hidden>📝</span>
            <span className="ml-1 hidden sm:inline">{debriefGuidatoInCorso ? 'Avvio…' : 'Debrief guidato'}</span>
          </button>
        )}
        {!nascondiExport && (
          <button onClick={onEsporta} className="btn-ghost shrink-0 px-2 py-1.5 text-xs sm:px-2.5" title="Esporta la conversazione in PDF">
            <span aria-hidden>⬇️</span>
            <span className="ml-1 hidden sm:inline">Esporta</span>
          </button>
        )}
      </header>

      {/* Lotto A: barra fissati — il messaggio importante resta in cima, come in Telegram. */}
      {primoFissato && (
        <div className="flex items-center gap-2 border-b border-brand-border bg-violet-100/70 px-4 py-1.5 text-xs">
          <span aria-hidden>📌</span>
          <span className="min-w-0 flex-1 truncate text-brand-text">
            {primoFissato.body || primoFissato.allegato?.nome || 'Messaggio fissato'}
          </span>
          <span className="shrink-0 text-brand-muted">{displayName(primoFissato.sender)}</span>
        </div>
      )}

      <div
          role="log"
          aria-live="polite"
          aria-label="Messaggi della conversazione"
          className="scrollbar-thin flex-1 space-y-1 overflow-y-auto bg-violet-50 px-4 py-4"
        >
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

          /* Lotto A: sondaggio — card con opzioni, conteggi e voto. */
          if (m.tipo === 'sondaggio' && m.sondaggio) {
            return <PollCard key={m.id} m={m} currentUserId={currentUserId} onVota={onVotaSondaggio} />;
          }

          /* Guida: messaggio-menu del bot nella chat di benvenuto. */
          if (m.tipo === 'menu' && m.menu && m.menu.length > 0) {
            return <MenuAiutoCard key={m.id} m={m} onTocco={onMenuAiuto} />;
          }

          /* Debrief guidato: domanda del bot (card viola). Il pulsante
           * Annulla ferma l'intervista (solo per chi la sta vivendo: il
           * server comunque rifiuta gli altri). */
          if (m.tipo === 'guidato') {
            return (
              <div key={m.id}>
                <div className="mx-auto max-w-xl rounded-2xl border-2 border-violet-500/50 bg-violet-100/70 p-4 shadow-panel">
                  <div className="mb-1.5 flex items-center gap-2 text-xs font-bold uppercase tracking-wide text-violet-700">
                    <span aria-hidden>🎤</span>
                    <span>
                      Debrief guidato
                      {m.guidato ? ` · domanda ${m.guidato.step} di ${m.guidato.totale}` : ''}
                    </span>
                  </div>
                  <p className="whitespace-pre-wrap text-sm leading-relaxed text-brand-text">{m.body}</p>
                  {m.sender !== currentUserId && (
                    <div className="mt-2 flex justify-end">
                      <button onClick={onAnnullaGuidato} className="btn-ghost px-2.5 py-1.5 text-[11px]" title="Ferma l'intervista del bot">
                        Annulla
                      </button>
                    </div>
                  )}
                </div>
              </div>
            );
          }

          /* Debrief: card dedicata, ben visibile (è il documento che resta). */
          if (m.tipo === 'debrief') {
            return (
              <div key={m.id}>
                {showDay && (
                  <div className="my-4 flex items-center gap-3">
                    <div className="h-px flex-1 bg-brand-border" />
                    <span className="text-[11px] font-medium text-brand-muted">{day}</span>
                    <div className="h-px flex-1 bg-brand-border" />
                  </div>
                )}
                <div className="mx-auto max-w-xl rounded-2xl border-2 border-violet-600/40 bg-white p-4 shadow-panel">
                  <div className="mb-1.5 flex items-center gap-2 text-xs font-bold uppercase tracking-wide text-violet-600">
                    <span aria-hidden>📋</span>
                    <span>
                      {m.aggiornamento ? 'Debrief aggiornato' : 'Debrief della chat'}
                      {m.versione ? ` · v${m.versione}` : ''}
                    </span>
                  </div>
                  <p className="whitespace-pre-wrap text-sm leading-relaxed text-brand-text">{m.body}</p>
                  <div className="mt-2 flex flex-wrap items-center justify-end gap-2">
                    <button onClick={onCorreggiDebrief} className="btn-ghost px-2.5 py-1.5 text-[11px]" title="Riprendi e correggi il debrief: ne esce una nuova versione">
                      ✏️ Correggi
                    </button>
                    {firmaAbilitata !== false && (
                      <button onClick={() => onFirmaSign(m)} className="btn-ghost px-2.5 py-1.5 text-[11px]" title="Genera il PDF e aprilo in V6 Sign per la firma">
                        ✍️ Firma con V6 Sign
                      </button>
                    )}
                    <span className="text-[10px] text-brand-muted">
                      {displayName(m.sender)} · {formatTime(m.ts)}
                    </span>
                  </div>
                </div>
              </div>
            );
          }

          /* Annuncio call del bot: nota centrata discreta. */
          if (m.tipo === 'call') {
            return (
              <div key={m.id} className="my-2 text-center">
                <span className="rounded-full bg-violet-900/5 px-3 py-1 text-xs text-brand-muted">{m.body}</span>
              </div>
            );
          }

          /* Allegato: bolla dedicata con nome, dimensione e download (media
           * autenticato: il file esce solo a chi ha la sessione). */
          if (m.allegato) {
            const kb = m.allegato.size > 0 ? ` · ${Math.max(1, Math.round(m.allegato.size / 1024))} KB` : '';
            const icona =
              m.allegato.msgtype === 'm.image'
                ? '🖼️'
                : m.allegato.msgtype === 'm.audio'
                  ? '🎧'
                  : m.allegato.msgtype === 'm.video'
                    ? '🎬'
                    : '📎';
            return (
              <div key={m.id}>
                {showDay && (
                  <div className="my-4 flex items-center gap-3">
                    <div className="h-px flex-1 bg-brand-border" />
                    <span className="text-[11px] font-medium text-brand-muted">{day}</span>
                    <div className="h-px flex-1 bg-brand-border" />
                  </div>
                )}
                <div className={`flex items-end gap-2 ${m.sender === currentUserId ? 'justify-end' : 'justify-start'}`}>
                  {m.sender !== currentUserId && <Avatar userId={m.sender} size="sm" />}
                  <div
                    className={`max-w-[78%] rounded-2xl border border-brand-border bg-brand-card px-3.5 py-2.5 shadow-panel sm:max-w-[65%] ${
                      m.pending ? 'opacity-60' : ''
                    }`}
                  >
                    <div className="mb-0.5 text-[11px] font-semibold text-violet-700">{displayName(m.sender)}</div>
                    {m.allegato.msgtype === 'm.audio' && m.allegato.url && !m.pending ? (
                      <AudioBolla mxc={m.allegato.url} risolutoreUrl={risolutoreUrl} />
                    ) : (
                      <button
                        onClick={() => onScaricaAllegato(m)}
                        disabled={m.pending || !m.allegato?.url}
                        className="flex w-full items-center gap-2 rounded-lg bg-violet-50 px-2.5 py-2 text-left transition hover:bg-brand-border/50 disabled:cursor-default"
                      >
                        <span aria-hidden className="text-lg">{icona}</span>
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-sm font-medium text-violet-900">{m.allegato.nome}</span>
                          <span className="block text-[10px] text-brand-muted">{m.pending ? 'invio…' : 'tocca per scaricare'}{kb}</span>
                        </span>
                      </button>
                    )}
                    {m.allegato.msgtype === 'm.file' &&
                      /\.pdf$/i.test(m.allegato.nome) &&
                      !m.pending &&
                      m.allegato.url &&
                      firmaAbilitata !== false && (
                        <button
                          onClick={() => onFirmaAllegato(m)}
                          className="mt-1.5 w-full rounded-lg border border-violet-600/40 px-2.5 py-1.5 text-[11px] font-semibold text-violet-700 transition hover:bg-violet-50"
                          title="Invia il PDF a V6 Sign per la firma"
                        >
                          ✍️ Firma con V6 Sign
                        </button>
                      )}
                  </div>
                </div>
              </div>
            );
          }

          const mine = m.sender === currentUserId;
          const grouped = prev && prev.sender === m.sender && m.ts - prev.ts < 5 * 60 * 1000 && !showDay;
          /* "Visto" sotto l'ultimo messaggio proprio (ricevute degli altri). */
          const ultimoMio = (() => {
            for (let j = messages.length - 1; j >= 0; j--) {
              if (messages[j].sender === currentUserId && !messages[j].pending) return messages[j].id;
            }
            return null;
          })();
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
                    mine ? 'rounded-br-md bg-violet-600 text-white' : 'rounded-bl-md bg-brand-card text-brand-text shadow-panel'
                  } ${m.pending ? 'opacity-60' : ''}`}
                >
                  {!mine && !grouped && (
                    <div className="mb-0.5 text-[11px] font-semibold text-violet-700">{displayName(m.sender)}</div>
                  )}
                  {m.rispostaA && m.rispostaA.id && (
                    <button
                      onClick={() => {
                        const origine = messages.find((x) => x.id === m.rispostaA?.id);
                        if (origine) setRispostaA(origine);
                      }}
                      className={`mb-1 block w-full rounded-lg border-l-2 px-2 py-1 text-left text-xs ${
                        mine ? 'border-white/60 bg-white/15 text-white/90' : 'border-violet-600/60 bg-violet-50 text-brand-muted'
                      }`}
                    >
                      <span className="block font-semibold">{m.rispostaA.autore ? displayName(m.rispostaA.autore) : 'Messaggio'}</span>
                      <span className="line-clamp-2">{m.rispostaA.testo || '(non disponibile in pagina)'}</span>
                    </button>
                  )}
                  <TestoConLink testo={m.body} mine={mine} grande evidenzia={nomiMembri} />
                  <div className={`mt-0.5 flex items-center justify-end gap-1 text-[10px] ${mine ? 'text-white/70' : 'text-brand-muted'}`}>
                    {m.modificato && <span>(modificato)</span>}
                    {formatTime(m.ts)}
                    {m.pending && ' · invio…'}
                    {mine && !m.pending && m.id === ultimoMio && visto && ' · Visto ✓✓'}
                  </div>
                </div>
              </div>
              {m.reazioni && Object.keys(m.reazioni).length > 0 && (
                <div className={`flex flex-wrap gap-1 ${mine ? 'justify-end pr-1' : 'pl-9'}`}>
                  {Object.entries(m.reazioni).map(([emoji, dati]) => (
                    <button
                      key={emoji}
                      onClick={() => onReagisci(m, emoji)}
                      className={`rounded-full border px-1.5 py-0.5 text-[11px] transition ${
                        dati.mioEventId
                          ? 'border-violet-600/50 bg-violet-600/10 text-violet-600'
                          : 'border-brand-border bg-brand-card text-brand-text hover:bg-violet-50'
                      }`}
                    >
                      {emoji} {dati.count > 1 ? dati.count : ''}
                    </button>
                  ))}
                </div>
              )}
              {!m.pending && (
                <AzioniMessaggio
                  m={m}
                  mine={mine}
                  fissato={fissati.includes(m.id)}
                  onFissa={onFissa}
                  onInoltra={onInoltra}
                  onReagisci={onReagisci}
                  onRispondi={setRispostaA}
                  onModifica={setInModifica}
                  onCancella={onCancella}
                />
              )}
            </div>
          );
        })}
        <div ref={bottomRef} />
      </div>

      {mostraGate && (
        <div className="flex flex-wrap items-center gap-2 border-t border-brand-border bg-violet-600/10 px-4 py-2.5">
          <span className="min-w-0 flex-1 text-sm text-violet-900">
            {gateDebrief
              ? '📞 Call terminata: buon momento per il debrief con le decisioni prese.'
              : promemoriaAperto
                ? '⏰ Il bot ricorda: la call è finita mezz\'ora fa — è il momento del debrief.'
                : `📊 Discussione ricca: ${dallUltimoDebrief} messaggi dall'ultimo debrief.`}
          </span>
          <button onClick={onPreparaDebrief} className="btn-primary px-3 py-1.5 text-xs" disabled={debriefInCorso}>
            {debriefInCorso ? 'Preparo…' : 'Prepara il debrief'}
          </button>
          <button onClick={onDebriefGuidato} className="btn-ghost px-3 py-1.5 text-xs" disabled={debriefGuidatoInCorso} title="Il bot fa le domande una alla volta">
            📝 Guidato
          </button>
          <button onClick={() => setGateIgnorato(true)} className="btn-ghost px-2 py-1.5 text-xs">
            Più tardi
          </button>
        </div>
      )}

      {(rispostaA || inModifica) && (
        <div className="flex items-center gap-2 border-t border-brand-border bg-violet-50 px-4 py-2 text-xs">
          <span className="min-w-0 flex-1 truncate text-brand-muted">
            {inModifica ? (
              <>
                ✏️ Modifica: <span className="font-medium text-violet-900">{inModifica.body}</span>
              </>
            ) : (
              <>
                ↩ In risposta a{' '}
                <span className="font-medium text-violet-900">
                  {rispostaA?.sender ? displayName(rispostaA.sender) : 'messaggio'}
                </span>
              </>
            )}
          </span>
          <button
            onClick={() => {
              setRispostaA(null);
              setInModifica(null);
            }}
            className="btn-ghost px-2 py-1 text-xs"
          >
            ✕
          </button>
        </div>
      )}

      {/* Lotto A (menzioni): lista suggerimenti sopra la barra di scrittura. */}
      {menzioneAperta && suggerimenti.length > 0 && (
        <div className="mx-4 mb-1 flex flex-wrap gap-1.5 rounded-xl border border-brand-border bg-brand-card px-3 py-2 shadow-panel">
          {suggerimenti.map((n) => (
            <button
              key={n}
              type="button"
              onClick={() => inserisciMenzione(n)}
              className="rounded-full bg-violet-50 px-2.5 py-1 text-xs font-medium text-violet-700 transition hover:bg-violet-100"
            >
              @{n}
            </button>
          ))}
        </div>
      )}

      {solaLettura ? (
        <div className="flex items-center justify-center gap-2 border-t border-brand-border bg-brand-card px-4 py-4 text-sm text-brand-muted">
          <span aria-hidden>📢</span> Canale aziendale in sola lettura: qui scrivono amministrazione e chief.
        </div>
      ) : (
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void send();
        }}
        className="flex items-end gap-1.5 border-t border-brand-border bg-brand-card px-2 py-2 sm:gap-2 sm:px-4 sm:py-3"
      >
        <input
          ref={fileRef}
          type="file"
          className="hidden"
          onChange={(e) => void allega(e.target.files?.[0] || null)}
        />
        <button
          type="button"
          onClick={() => fileRef.current?.click()}
          disabled={allegando}
          className="btn-ghost shrink-0 p-2"
          title="Allega un file (max 10 MB)"
        >
          {allegando ? (
            <span className="block h-5 w-5 animate-spin rounded-full border-2 border-brand-muted border-t-transparent" />
          ) : (
            <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="2">
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                d="M15.172 7l-6.586 6.586a2 2 0 102.828 2.828l6.414-6.586a4 4 0 10-5.656-5.656l-6.415 6.585a6 6 0 108.486 8.486L20 13"
              />
            </svg>
          )}
        </button>
        <button
          type="button"
          onClick={() => setProgrammaAperto(true)}
          className="btn-ghost shrink-0 p-2"
          title="Programma un messaggio: il bot lo invia all'ora stabilita"
        >
          <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="2">
            <path strokeLinecap="round" strokeLinejoin="round" d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z" />
          </svg>
        </button>
        <button
          type="button"
          onClick={() => setRiservatoAperto(true)}
          className="btn-ghost shrink-0 p-2"
          title="Allegato riservato: cifrato nel browser, si apre solo con la passphrase"
        >
          🔒
        </button>
        {registrando >= 0 ? (
          <div className="flex flex-1 items-center gap-2 rounded-lg bg-red-50 px-3 py-2">
            <span className="h-2.5 w-2.5 animate-pulse rounded-full bg-red-600" />
            <span className="text-sm font-semibold text-red-700">
              Registrazione… {Math.floor(registrando / 60)}:{String(registrando % 60).padStart(2, '0')}
            </span>
            <button type="button" onClick={() => fermaRegistrazione(false)} className="btn-ghost ml-auto px-2 py-1 text-xs">
              Annulla
            </button>
            <button type="button" onClick={() => fermaRegistrazione(true)} className="btn-primary px-2.5 py-1 text-xs">
              Invia
            </button>
          </div>
        ) : (
          <>
            {/* Bolla di scrittura stile WhatsApp: a riposo è una riga sola,
             * tutta lunga (il placeholder resta corto per non andare a capo
             * sugli schermi stretti) e cresce col testo fino a ~6 righe. */}
            <div className="min-w-0 flex-1 rounded-3xl border border-brand-border bg-white px-4 py-2 shadow-sm transition focus-within:border-violet-400 focus-within:ring-2 focus-within:ring-violet-500/20">
              <textarea
                ref={campoRef}
                value={draft}
                onChange={(e) => {
                  setDraft(e.target.value);
                  setMenzioneAperta(e.target.value.endsWith('@'));
                  onTyping();
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault();
                    setMenzioneAperta(false);
                    void send();
                  }
                  if (e.key === 'Escape') setMenzioneAperta(false);
                }}
                rows={1}
                placeholder="Scrivi un messaggio…"
                className="scrollbar-thin block max-h-36 w-full resize-none bg-transparent py-1 text-base leading-relaxed text-brand-text placeholder-brand-muted focus:outline-none"
              />
            </div>
            {!draft.trim() && !inModifica && (
              <button
                type="button"
                onClick={() => void avviaRegistrazione()}
                className="btn-ghost shrink-0 p-2"
                title="Registra un messaggio vocale"
              >
                <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="2">
                  <path
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    d="M19 11a7 7 0 01-7 7m0 0a7 7 0 01-7-7m7 7v4m0 0H8m4 0h4m-3-9a3 3 0 01-3-3V5a3 3 0 116 0v6a3 3 0 01-3 3z"
                  />
                </svg>
              </button>
            )}
          </>
        )}
        <button
          type="submit"
          className="btn-primary shrink-0 rounded-full p-3"
          disabled={registrando >= 0 || !draft.trim() || sending}
          title="Invia"
        >
          <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="2">
            <path strokeLinecap="round" strokeLinejoin="round" d="M12 19l9 2-9-18-9 18 9-2zm0 0v-8" />
          </svg>
        </button>
      </form>
      )}

      {programmaAperto && (
        <ProgrammaMessaggioDialog
          testoIniziale={draft}
          onChiudi={() => setProgrammaAperto(false)}
          onProgramma={async (testo, quando) => {
            const ok = await onProgrammaMessaggio(testo, quando);
            if (ok) {
              setProgrammaAperto(false);
              setDraft('');
            }
          }}
        />
      )}

      {/* Lotto S2: allegato riservato — file cifrato nel browser + passphrase. */}
      {riservatoAperto && (
        <AllegaRiservatoDialog
          onChiudi={() => setRiservatoAperto(false)}
          onInvia={async (file, passphrase) => {
            setRiservatoAperto(false);
            await onAllegaRiservato(file, passphrase);
          }}
        />
      )}
    </div>
  );
}

/* Programma un messaggio: il server lo conserva e lo sweeper lo invia in
 * chat quando arriva l'ora (precisione a minuti, come i promemoria call). */
function ProgrammaMessaggioDialog({
  testoIniziale,
  onChiudi,
  onProgramma,
}: {
  testoIniziale: string;
  onChiudi: () => void;
  onProgramma: (testo: string, quando: number) => Promise<void>;
}) {
  const [testo, setTesto] = useState(testoIniziale);
  const [quando, setQuando] = useState(() => {
    const d = new Date(Date.now() + 60 * 60 * 1000);
    d.setMinutes(0, 0, 0);
    const p = (n: number) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
  });
  const [invio, setInvio] = useState(false);

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 p-0 sm:items-center sm:p-6" onClick={onChiudi}>
      <div
        className="card-surface w-full max-w-md rounded-b-none p-6 sm:rounded-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <h2 className="text-lg font-bold text-violet-900">Programma un messaggio</h2>
        <p className="mt-1 text-sm text-brand-muted">
          Il bot lo invia in chat all&apos;ora che scegli (precisione a qualche minuto). Utile per i
          promemoria di fine giornata o per riepiloghi a orario prestabilito.
        </p>
        <textarea
          value={testo}
          onChange={(e) => setTesto(e.target.value)}
          rows={4}
          placeholder="Testo del messaggio…"
          className="input-field mt-3 w-full resize-none"
          maxLength={3000}
        />
        <label htmlFor="msg-quando" className="mt-3 mb-1 block text-sm font-medium text-violet-900">
          Invia alle
        </label>
        <input
          id="msg-quando"
          type="datetime-local"
          className="input-field w-full"
          value={quando}
          onChange={(e) => setQuando(e.target.value)}
        />
        <div className="mt-4 flex gap-2">
          <button type="button" onClick={onChiudi} className="btn-ghost flex-1">
            Annulla
          </button>
          <button
            type="button"
            className="btn-primary flex-1"
            disabled={!testo.trim() || invio}
            onClick={() => {
              setInvio(true);
              void onProgramma(testo.trim(), new Date(quando).getTime()).finally(() => setInvio(false));
            }}
          >
            {invio ? 'Programmo…' : 'Programma'}
          </button>
        </div>
      </div>
    </div>
  );
}

/* Pannello Dispositivi e sessioni: elenco delle sessioni attive dell'account,
 * revoca singola (con password, via UIAA) e disconnessione globale. */
function PannelloDispositivi({
  client,
  dispositivoCorrente,
  onChiudi,
  onLogoutTutti,
}: {
  client: V6ChatClient | null;
  dispositivoCorrente: string;
  onChiudi: () => void;
  onLogoutTutti: () => void;
}) {
  const [dispositivi, setDispositivi] = useState<Dispositivo[] | null>(null);
  const [errore, setErrore] = useState<string | null>(null);
  const [inCorso, setInCorso] = useState<string | null>(null);

  useEffect(() => {
    let vivo = true;
    if (!client) return;
    client
      .listaDispositivi()
      .then((d) => {
        if (vivo) setDispositivi(d);
      })
      .catch((err) => {
        if (vivo) setErrore(err instanceof Error ? err.message : 'Elenco non disponibile');
      });
    return () => {
      vivo = false;
    };
  }, [client]);

  async function revoca(id: string) {
    if (!client) return;
    const password = window.prompt('Per confermare la revoca, inserisci la tua password V6:');
    if (!password) return;
    setInCorso(id);
    setErrore(null);
    try {
      await client.disconnettiDispositivo(id, password);
      setDispositivi((prev) => (prev ? prev.filter((d) => d.device_id !== id) : prev));
    } catch (err) {
      setErrore(err instanceof Error ? err.message : 'Revoca non riuscita');
    } finally {
      setInCorso(null);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 p-0 sm:items-center sm:p-6" onClick={onChiudi}>
      <div
        className="card-surface max-h-[90vh] w-full max-w-md overflow-y-auto rounded-b-none p-6 sm:rounded-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <h2 className="text-lg font-bold text-violet-900">Dispositivi e sessioni</h2>
        <p className="mt-1 text-sm text-brand-muted">
          Tutti i dispositivi collegati al tuo account. Revoca quelli che non riconosci: la sessione
          revocata perde l&apos;accesso subito.
        </p>
        {errore && (
          <div className="mt-3 rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-sm text-red-700">{errore}</div>
        )}
        {!dispositivi && !errore && <p className="mt-4 text-sm text-brand-muted">Carico i dispositivi…</p>}
        {dispositivi && (
          <div className="mt-4 space-y-2">
            {dispositivi.map((d) => {
              const corrente = d.device_id === dispositivoCorrente;
              return (
                <div
                  key={d.device_id}
                  className={`rounded-xl border p-3 ${corrente ? 'border-violet-600/50 bg-violet-600/5' : 'border-brand-border'}`}
                >
                  <div className="flex items-center gap-2">
                    <span className="min-w-0 flex-1 truncate text-sm font-semibold text-violet-900">
                      {d.display_name || d.device_id}
                    </span>
                    {corrente && (
                      <span className="shrink-0 rounded-full bg-violet-600/10 px-2 py-0.5 text-[10px] font-semibold text-violet-600">
                        Questo dispositivo
                      </span>
                    )}
                  </div>
                  <div className="mt-0.5 text-[11px] text-brand-muted">
                    {d.last_seen_ts ? `Ultimo accesso: ${new Date(d.last_seen_ts).toLocaleString('it-IT')}` : 'Ultimo accesso: —'}
                    {d.last_seen_ip ? ` · ${d.last_seen_ip}` : ''}
                  </div>
                  {!corrente && (
                    <button
                      onClick={() => void revoca(d.device_id)}
                      disabled={inCorso === d.device_id}
                      className="btn-ghost mt-2 px-2.5 py-1.5 text-xs text-red-700"
                    >
                      {inCorso === d.device_id ? 'Revoco…' : 'Revoca sessione'}
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        )}
        <div className="mt-5 flex flex-wrap gap-2">
          <button
            type="button"
            className="btn-ghost flex-1 text-red-700"
            onClick={() => {
              conferma({
                titolo: 'Disconnettere tutte le sessioni?',
                testo: 'Compresa questa: dovrai rifare l’accesso ovunque.',
                conferma: 'Disconnetti',
                pericoloso: true,
              }).then((si) => {
                if (!si) return;
                if (client) {
                  client
                    .logoutTutti()
                    .then(onLogoutTutti)
                    .catch(() => onLogoutTutti());
                } else {
                  onLogoutTutti();
                }
              });
            }}
          >
            Esci da tutti i dispositivi
          </button>
          <button type="button" onClick={onChiudi} className="btn-primary flex-1">
            Chiudi
          </button>
        </div>
      </div>
    </div>
  );
}

/* Ricerca nei messaggi: server-side (Matrix search) con fallback locale sui
 * nomi delle stanze se l'homeserver non supporta la ricerca full-text. */
function RicercaDialog({
  client,
  rooms,
  onChiudi,
  onApri,
}: {
  client: V6ChatClient | null;
  rooms: Record<string, RoomInfo>;
  onChiudi: () => void;
  onApri: (roomId: string) => void;
}) {
  const [termine, setTermine] = useState('');
  const [risultati, setRisultati] = useState<Array<{ roomId: string; testo: string; ts: number }> | null>(null);
  const [inCorso, setInCorso] = useState(false);
  const [nota, setNota] = useState<string | null>(null);

  async function cerca() {
    if (!termine.trim() || inCorso) return;
    setInCorso(true);
    setNota(null);
    try {
      if (client) {
        const esiti = await client.cerca(termine.trim());
        setRisultati(esiti.map((r) => ({ roomId: r.roomId, testo: r.testo, ts: r.ts })));
      } else {
        setRisultati([]);
      }
    } catch {
      const t = termine.trim().toLowerCase();
      setRisultati(
        Object.values(rooms)
          .filter((r) => r.name.toLowerCase().includes(t) || (r.topic || '').toLowerCase().includes(t))
          .map((r) => ({ roomId: r.id, testo: `${r.isSpace ? 'Tavolo' : 'Chat'}: ${r.name}`, ts: r.lastActivity })),
      );
      setNota('Ricerca full-text non disponibile: mostro le chat il cui titolo corrisponde.');
    } finally {
      setInCorso(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 p-0 sm:items-center sm:p-6" onClick={onChiudi}>
      <div
        className="card-surface max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-b-none p-6 sm:rounded-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <h2 className="text-lg font-bold text-violet-900">Cerca nei messaggi</h2>
        <form
          className="mt-3 flex gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            void cerca();
          }}
        >
          <input
            type="text"
            className="input-field flex-1"
            placeholder="Parola o frase da cercare…"
            value={termine}
            onChange={(e) => setTermine(e.target.value)}
            autoFocus
          />
          <button type="submit" className="btn-primary px-3.5" disabled={!termine.trim() || inCorso}>
            {inCorso ? '…' : 'Cerca'}
          </button>
        </form>
        {nota && <p className="mt-2 text-xs text-amber-700">{nota}</p>}
        {risultati && risultati.length === 0 && <p className="mt-4 text-sm text-brand-muted">Nessun risultato.</p>}
        {risultati && risultati.length > 0 && (
          <div className="mt-4 space-y-1.5">
            {risultati.map((r, i) => (
              <button
                key={`${r.roomId}-${i}`}
                onClick={() => onApri(r.roomId)}
                className="block w-full rounded-lg border border-brand-border px-3 py-2 text-left transition hover:bg-violet-50"
              >
                <span className="block truncate text-xs font-semibold text-violet-900">
                  {rooms[r.roomId]?.name || r.roomId}
                </span>
                <span className="line-clamp-2 text-xs text-brand-muted">{r.testo}</span>
              </button>
            ))}
          </div>
        )}
        <div className="mt-4 flex justify-end">
          <button type="button" onClick={onChiudi} className="btn-ghost">
            Chiudi
          </button>
        </div>
      </div>
    </div>
  );
}

/* QR di invito: la controparte scansiona e si trova utente+password gia'
 * compilati nella schermata di login (nessuna credenziale digitata a mano). */
function QrInvitoDialog({ dati, onChiudi }: { dati: { utente: string; password: string }; onChiudi: () => void }) {
  const [qr, setQr] = useState<string | null>(null);
  const [copiato, setCopiato] = useState(false);
  const link = `https://www.v6impresa.it/chat#u=${encodeURIComponent(dati.utente)}&p=${encodeURIComponent(dati.password)}`;

  useEffect(() => {
    let vivo = true;
    QRCode.toDataURL(link, { width: 320, margin: 2, color: { dark: '#2e1065', light: '#ffffff' } })
      .then((url) => {
        if (vivo) setQr(url);
      })
      .catch(() => {
        /* il QR resta opzionale: le credenziali sono mostrate sotto */
      });
    return () => {
      vivo = false;
    };
  }, [link]);

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 p-0 sm:items-center sm:p-6" onClick={onChiudi}>
      <div
        className="card-surface w-full max-w-sm rounded-b-none p-6 text-center sm:rounded-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <h2 className="text-lg font-bold text-violet-900">Invito pronto</h2>
        <p className="mt-1 text-sm text-brand-muted">
          Fai scansionare questo QR alla controparte: si apre V6 Chat con l&apos;accesso gia&apos; compilato.
        </p>
        {qr ? (
          /* eslint-disable-next-line @next/next/no-img-element -- QR generato al volo come data URL: next/image non lo ottimizza */
          <img src={qr} alt="QR di invito" className="mx-auto mt-4 h-56 w-56 rounded-xl border border-brand-border" />
        ) : (
          <div className="mx-auto mt-4 flex h-56 w-56 items-center justify-center rounded-xl border border-dashed border-brand-border text-xs text-brand-muted">
            QR non generato: usa le credenziali sotto
          </div>
        )}
        <div className="mt-4 rounded-lg bg-violet-50 px-3 py-2 text-left text-xs">
          <div className="truncate font-mono font-semibold text-violet-900">{dati.utente}</div>
          <div className="truncate font-mono text-brand-muted">{dati.password}</div>
        </div>
        <div className="mt-4 flex gap-2">
          <button
            type="button"
            className="btn-ghost flex-1"
            onClick={() => {
              navigator.clipboard
                ?.writeText(`${dati.utente} / ${dati.password}`)
                .then(() => setCopiato(true))
                .catch(() => undefined);
            }}
          >
            {copiato ? 'Copiato ✓' : 'Copia credenziali'}
          </button>
          <button type="button" onClick={onChiudi} className="btn-primary flex-1">
            Chiudi
          </button>
        </div>
      </div>
    </div>
  );
}

interface DatiTavolo {
  nome: string;
  descrizione: string;
  invitati: string[];
  esterno?: { nome: string; password: string };
  tipo?: string;
}

interface NuovoTavoloDialogProps {
  chi: ChiSono | null;
  onChiudi: () => void;
  onCrea: (dati: DatiTavolo) => Promise<void>;
}

/* Composizione di un nuovo tavolo (amministrazione e chief agent): nome,
 * descrizione, agenti scelti dalla rubrica (con il loro livello) e, per i
 * tavoli bianchi, la controparte esterna (l'account viene creato al momento:
 * la registrazione pubblica dell'homeserver è chiusa). */
function NuovaChatDialog({ onChiudi, onCrea }: { onChiudi: () => void; onCrea: (nome: string) => Promise<void> }) {
  const [nome, setNome] = useState('');
  const [errore, setErrore] = useState<string | null>(null);
  const [creando, setCreando] = useState(false);

  async function crea() {
    if (!nome.trim() || creando) return;
    setErrore(null);
    setCreando(true);
    try {
      await onCrea(nome.trim());
    } catch (err) {
      setErrore(err instanceof Error ? err.message : 'Creazione non riuscita');
      setCreando(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 p-0 sm:items-center sm:p-6" onClick={onChiudi}>
      <div
        className="card-surface w-full max-w-md rounded-b-none p-6 sm:rounded-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <h2 className="text-lg font-bold text-violet-900">Nuova chat di lavoro</h2>
        <p className="mt-1 text-sm text-brand-muted">Il titolo è il lavoro che state per fare.</p>
        <div className="mt-4">
          <label htmlFor="chat-nome" className="mb-1 block text-sm font-medium text-violet-900">
            Nome della chat
          </label>
          <input
            id="chat-nome"
            type="text"
            className="input-field"
            placeholder="Es. accessondata room"
            value={nome}
            onChange={(e) => setNome(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') void crea();
            }}
            maxLength={80}
            autoFocus
          />
        </div>
        {errore && <p className="mt-3 text-sm text-red-600">{errore}</p>}
        <div className="mt-5 flex justify-end gap-2">
          <button type="button" className="btn-ghost" onClick={onChiudi} disabled={creando}>
            Annulla
          </button>
          <button type="button" className="btn-primary" onClick={() => void crea()} disabled={!nome.trim() || creando}>
            {creando ? 'Creazione…' : 'Crea chat'}
          </button>
        </div>
      </div>
    </div>
  );
}

/* ─── Lotto A: sondaggi ─────────────────────────────────────────────── */

/* Card di un sondaggio: opzioni con conteggi dalle reazioni "📊 opzione",
 * barra percentuale e voto con un tap (come WhatsApp). */
/* Menu guida del bot (chat di benvenuto): pulsanti degli argomenti,
 * al tocco il bot spiega in chat. */
function MenuAiutoCard({
  m,
  onTocco,
}: {
  m: ChatMessage;
  onTocco: (m: ChatMessage, voce: { id: string; titolo: string }) => void;
}) {
  const voci = m.menu || [];
  return (
    <div className="flex items-start gap-2 px-1">
      <div className="max-w-[85%] rounded-2xl border border-violet-600/30 bg-white px-3.5 py-2.5 shadow-panel">
        <div className="mb-0.5 text-[11px] font-semibold uppercase tracking-wide text-violet-600">🧭 Come funziona V6 Chat</div>
        <p className="text-sm font-semibold text-violet-900">Tocca un argomento: il bot te lo spiega</p>
        <div className="mt-2 grid grid-cols-1 gap-1.5 sm:grid-cols-2">
          {voci.map((v) => (
            <button
              key={v.id}
              type="button"
              onClick={() => onTocco(m, { id: v.id, titolo: v.titolo })}
              className="rounded-lg border border-brand-border bg-brand-card px-2.5 py-1.5 text-left text-xs font-medium text-brand-text transition hover:bg-violet-50"
            >
              <span className="mr-1">{v.emoji}</span>
              {v.titolo}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}

function PollCard({
  m,
  currentUserId,
  onVota,
}: {
  m: ChatMessage;
  currentUserId: string;
  onVota: (m: ChatMessage, opzione: string) => void;
}) {
  const sondaggio = m.sondaggio!;
  const conteggi = sondaggio.opzioni.map((opzione) => {
    const chiave = `📊 ${opzione}`;
    return { opzione, count: m.reazioni?.[chiave]?.count || 0, mio: !!m.reazioni?.[chiave]?.mioEventId };
  });
  const totale = conteggi.reduce((s, c) => s + c.count, 0);
  return (
    <div className="flex items-start gap-2 px-1">
      <div className="max-w-[85%] rounded-2xl border border-violet-600/30 bg-white px-3.5 py-2.5 shadow-panel">
        <div className="mb-0.5 text-[11px] font-semibold uppercase tracking-wide text-violet-600">📊 Sondaggio</div>
        <p className="text-sm font-semibold text-violet-900">{sondaggio.domanda}</p>
        <div className="mt-2 space-y-1.5">
          {conteggi.map((c) => {
            const perc = totale > 0 ? Math.round((c.count / totale) * 100) : 0;
            return (
              <button
                key={c.opzione}
                onClick={() => onVota(m, c.opzione)}
                className={`block w-full rounded-lg border px-2.5 py-1.5 text-left transition ${
                  c.mio ? 'border-violet-600/60 bg-violet-50' : 'border-brand-border bg-brand-card hover:bg-violet-50'
                }`}
              >
                <span className="flex items-center justify-between gap-2 text-xs">
                  <span className="min-w-0 truncate font-medium text-brand-text">
                    {c.mio ? '✅ ' : ''}
                    {c.opzione}
                  </span>
                  <span className="shrink-0 text-brand-muted">{totale > 0 ? `${perc}% · ${c.count}` : ''}</span>
                </span>
                {totale > 0 && (
                  <span className="mt-1 block h-1 w-full overflow-hidden rounded-full bg-brand-border">
                    <span className="block h-full rounded-full bg-violet-500" style={{ width: `${perc}%` }} />
                  </span>
                )}
              </button>
            );
          })}
        </div>
        <div className="mt-1.5 flex items-center justify-between text-[10px] text-brand-muted">
          <span>{totale === 0 ? 'Nessun voto' : `${totale} ${totale === 1 ? 'voto' : 'voti'}`}</span>
          <span>{m.sender === currentUserId ? 'il tuo sondaggio' : displayName(m.sender)}</span>
        </div>
      </div>
    </div>
  );
}

/* Composizione di un sondaggio: domanda + 2-4 opzioni. */
function SondaggioDialog({
  onChiudi,
  onCrea,
}: {
  onChiudi: () => void;
  onCrea: (domanda: string, opzioni: string[]) => Promise<void>;
}) {
  const [domanda, setDomanda] = useState('');
  const [opzioni, setOpzioni] = useState(['', '']);
  const [creando, setCreando] = useState(false);
  const [errore, setErrore] = useState<string | null>(null);

  const piene = opzioni.map((o) => o.trim()).filter(Boolean);
  const valida = !!domanda.trim() && piene.length >= 2;

  async function crea() {
    if (!valida || creando) return;
    setCreando(true);
    setErrore(null);
    try {
      await onCrea(domanda.trim(), piene);
    } catch (err) {
      setErrore(err instanceof Error ? err.message : 'Creazione non riuscita');
      setCreando(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 p-0 sm:items-center sm:p-6" onClick={onChiudi}>
      <div
        className="card-surface w-full max-w-md rounded-b-none p-6 sm:rounded-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <h2 className="text-lg font-bold text-violet-900">Nuovo sondaggio</h2>
        <p className="mt-1 text-sm text-brand-muted">Per decidere insieme, con un tap.</p>
        <div className="mt-4">
          <label htmlFor="sondaggio-domanda" className="mb-1 block text-sm font-medium text-violet-900">
            Domanda
          </label>
          <input
            id="sondaggio-domanda"
            type="text"
            className="input-field"
            placeholder="Es. Concludiamo l'offerta al 12%?"
            value={domanda}
            onChange={(e) => setDomanda(e.target.value)}
            maxLength={140}
            autoFocus
          />
        </div>
        <div className="mt-3 space-y-2">
          {opzioni.map((o, i) => (
            <input
              key={i}
              type="text"
              className="input-field"
              placeholder={`Opzione ${i + 1}`}
              value={o}
              maxLength={60}
              onChange={(e) => setOpzioni((prev) => prev.map((p, j) => (j === i ? e.target.value : p)))}
            />
          ))}
          {opzioni.length < 4 && (
            <button type="button" className="btn-ghost w-full text-xs" onClick={() => setOpzioni((p) => [...p, ''])}>
              + Aggiungi opzione
            </button>
          )}
        </div>
        {errore && <p className="mt-3 text-sm text-red-600">{errore}</p>}
        <div className="mt-5 flex justify-end gap-2">
          <button type="button" className="btn-ghost" onClick={onChiudi} disabled={creando}>
            Annulla
          </button>
          <button type="button" className="btn-primary" onClick={() => void crea()} disabled={!valida || creando}>
            {creando ? 'Invio…' : 'Invia sondaggio'}
          </button>
        </div>
      </div>
    </div>
  );
}

/* Inoltro di un messaggio: chat dirette + i tavoli con le loro chat. */
function InoltraDialog({
  tavoli,
  rooms,
  chatDirette,
  onChiudi,
  onInoltra,
}: {
  tavoli: RoomInfo[];
  rooms: Record<string, RoomInfo>;
  chatDirette: RoomInfo[];
  onChiudi: () => void;
  onInoltra: (roomId: string) => void;
}) {
  const [filtro, setFiltro] = useState('');
  const f = filtro.trim().toLowerCase();
  const match = (nome: string) => !f || nome.toLowerCase().includes(f);
  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 p-0 sm:items-center sm:p-6" onClick={onChiudi}>
      <div
        className="card-surface max-h-[80vh] w-full max-w-md overflow-y-auto rounded-b-none p-6 sm:rounded-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <h2 className="text-lg font-bold text-violet-900">Inoltra in…</h2>
        <input
          type="text"
          className="input-field mt-3"
          placeholder="Cerca chat o tavolo…"
          value={filtro}
          onChange={(e) => setFiltro(e.target.value)}
          autoFocus
        />
        <div className="mt-3 space-y-1">
          {chatDirette.filter((r) => match(r.name)).map((r) => (
            <button
              key={r.id}
              onClick={() => onInoltra(r.id)}
              className="block w-full rounded-lg border border-brand-border px-3 py-2 text-left transition hover:bg-violet-50"
            >
              <span className="block truncate text-sm font-medium text-violet-900">💬 {r.name}</span>
            </button>
          ))}
          {tavoli.map((t) => {
            const figlie = t.childIds.map((cid) => rooms[cid]).filter(Boolean).filter((r) => match(r.name));
            if (figlie.length === 0) return null;
            return (
              <div key={t.id}>
                <div className="mt-2 px-1 text-[11px] font-semibold uppercase tracking-wider text-brand-muted">{t.name}</div>
                {figlie.map((r) => (
                  <button
                    key={r.id}
                    onClick={() => onInoltra(r.id)}
                    className="block w-full rounded-lg px-3 py-2 text-left text-sm transition hover:bg-violet-50"
                  >
                    <span className="truncate text-brand-text">{r.name}</span>
                  </button>
                ))}
              </div>
            );
          })}
        </div>
        <div className="mt-4 flex justify-end">
          <button type="button" onClick={onChiudi} className="btn-ghost">
            Annulla
          </button>
        </div>
      </div>
    </div>
  );
}

/* ─── Lotto S2: allegati riservati ───────────────────────────────────── */

/* Invio: si sceglie il file e la passphrase (cifratura AES-256-GCM nel
 * browser: il server vede solo un blob). */
function AllegaRiservatoDialog({
  onChiudi,
  onInvia,
}: {
  onChiudi: () => void;
  onInvia: (file: File, passphrase: string) => Promise<void> | void;
}) {
  const [file, setFile] = useState<File | null>(null);
  const [passphrase, setPassphrase] = useState('');
  const [invio, setInvio] = useState(false);
  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 p-0 sm:items-center sm:p-6" onClick={onChiudi}>
      <div
        className="card-surface w-full max-w-md rounded-b-none p-6 sm:rounded-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <h2 className="text-lg font-bold text-violet-900">🔒 Allegato riservato</h2>
        <p className="mt-1 text-sm text-brand-muted">
          Il file viene cifrato nel browser con AES-256-GCM: nessuno senza la passphrase può leggerlo, nemmeno il server.
        </p>
        <input
          type="file"
          className="input-field mt-4"
          onChange={(e) => setFile(e.target.files?.[0] || null)}
        />
        <label htmlFor="riservato-pass" className="mt-3 mb-1 block text-sm font-medium text-violet-900">
          Passphrase (minimo 8 caratteri)
        </label>
        <input
          id="riservato-pass"
          type="password"
          className="input-field"
          value={passphrase}
          onChange={(e) => setPassphrase(e.target.value)}
          placeholder="Condividila di persona o a voce"
        />
        <div className="mt-5 flex justify-end gap-2">
          <button type="button" className="btn-ghost" onClick={onChiudi} disabled={invio}>
            Annulla
          </button>
          <button
            type="button"
            className="btn-primary"
            disabled={!file || passphrase.length < 8 || invio}
            onClick={async () => {
              if (!file) return;
              setInvio(true);
              await onInvia(file, passphrase);
              setInvio(false);
            }}
          >
            {invio ? 'Cifro e invio…' : 'Cifra e invia'}
          </button>
        </div>
      </div>
    </div>
  );
}

/* Sblocco in ricezione: chiede la passphrase (precompilata se già salvata
 * sul dispositivo per questa chat) e scarica il file decifrato. */
function RiservatoPassDialog({
  nome,
  precompilata,
  onChiudi,
  onConferma,
}: {
  nome: string;
  precompilata: string;
  onChiudi: () => void;
  onConferma: (passphrase: string) => void;
}) {
  const [passphrase, setPassphrase] = useState(precompilata);
  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 p-0 sm:items-center sm:p-6" onClick={onChiudi}>
      <div
        className="card-surface w-full max-w-sm rounded-b-none p-6 sm:rounded-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <h2 className="text-lg font-bold text-violet-900">🔒 Documento riservato</h2>
        <p className="mt-1 truncate text-sm text-brand-muted">{nome}</p>
        <input
          type="password"
          className="input-field mt-4"
          placeholder="Passphrase del documento"
          value={passphrase}
          onChange={(e) => setPassphrase(e.target.value)}
          autoFocus
        />
        <div className="mt-5 flex justify-end gap-2">
          <button type="button" className="btn-ghost" onClick={onChiudi}>
            Annulla
          </button>
          <button type="button" className="btn-primary" disabled={!passphrase} onClick={() => onConferma(passphrase)}>
            Scarica
          </button>
        </div>
      </div>
    </div>
  );
}

/* ─── Lotto F: impostazioni personali ────────────────────────────────── */

/* Pannello "Impostazioni" in stile WhatsApp/Telegram: profilo in cima,
 * poi notifiche (tono, volume, vibrazione, anteprima, silenzio notturno)
 * e stato delle push. Tutto salvato sul dispositivo. */
function ImpostazioniDialog({
  impostazioni,
  profilo,
  pushState,
  pushAvailable,
  userId,
  google,
  googleOccupato,
  onCollegaGoogle,
  onRicaricaGoogle,
  onScollegaGoogle,
  onChiudi,
  onSalva,
  onImpostaAvatar,
  onImpostaNome,
  onDisattivaPush,
  improntaAttiva,
  onAttivaImpronta,
  onRimuoviImpronta,
}: {
  impostazioni: Impostazioni;
  profilo: { nome?: string; avatarUrl?: string };
  pushState: 'off' | 'on' | 'blocked' | 'na';
  pushAvailable: boolean;
  userId: string;
  google: { connesso: boolean; email: string };
  googleOccupato: boolean;
  onCollegaGoogle: () => void;
  onRicaricaGoogle: () => void;
  onScollegaGoogle: () => void;
  onDisattivaPush?: () => void;
  improntaAttiva: boolean;
  onAttivaImpronta: () => Promise<string | null>;
  onRimuoviImpronta: () => void;
  onChiudi: () => void;
  onSalva: (nuove: Impostazioni) => void;
  onImpostaAvatar: (file: File) => void | Promise<void>;
  onImpostaNome: (nome: string) => void | Promise<void>;
}) {
  const [bozza, setBozza] = useState(impostazioni);
  const [nome, setNome] = useState(profilo.nome || '');
  const avatarRef = useRef<HTMLInputElement | null>(null);
  const [salvatoNome, setSalvatoNome] = useState(false);

  function salva() {
    onSalva(bozza);
    onChiudi();
  }

  const etichettaPush =
    pushState === 'on'
      ? 'Attive: ricevi i messaggi anche a app chiusa'
      : pushState === 'blocked'
        ? 'Bloccate dal browser: sbloccale dalle impostazioni del sito'
        : pushState === 'na'
          ? 'Non disponibili su questo dispositivo'
          : pushAvailable
            ? 'Da attivare per ricevere i messaggi anche a app chiusa'
            : 'Servono le chiavi push sul server: parlane con l\'amministrazione';

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 p-0 sm:items-center sm:p-6" onClick={onChiudi}>
      <div
        className="card-surface max-h-[90vh] w-full max-w-md overflow-y-auto rounded-b-none p-6 sm:rounded-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <h2 className="text-lg font-bold text-violet-900">Impostazioni</h2>

        {/* Profilo: foto e nome visualizzato (sincronizzati su Matrix). */}
        <div className="mt-4 flex items-center gap-3 rounded-xl border border-brand-border p-3">
          <button
            type="button"
            onClick={() => avatarRef.current?.click()}
            title="Cambia la foto profilo"
            className="shrink-0 rounded-full transition hover:opacity-80"
          >
            <Avatar userId={userId} />
          </button>
          <input
            ref={avatarRef}
            type="file"
            accept="image/*"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) void onImpostaAvatar(f);
              if (avatarRef.current) avatarRef.current.value = '';
            }}
          />
          <div className="min-w-0 flex-1">
            <label htmlFor="profilo-nome" className="mb-1 block text-[11px] font-medium text-brand-muted">
              Nome visualizzato (tocca la foto per cambiarla)
            </label>
            <div className="flex gap-2">
              <input
                id="profilo-nome"
                type="text"
                className="input-field flex-1"
                value={nome}
                maxLength={60}
                onChange={(e) => {
                  setNome(e.target.value);
                  setSalvatoNome(false);
                }}
              />
              <button
                type="button"
                className="btn-ghost px-2.5 text-xs"
                disabled={!nome.trim() || nome === profilo.nome}
                onClick={async () => {
                  await onImpostaNome(nome.trim());
                  setSalvatoNome(true);
                }}
              >
                {salvatoNome ? 'Salvato ✓' : 'Salva'}
              </button>
            </div>
          </div>
        </div>

        {/* Notifiche. */}
        <h3 className="mt-5 text-xs font-semibold uppercase tracking-wider text-brand-muted">Notifiche</h3>
        <div className="mt-2 space-y-1">
          <label className="flex items-center justify-between rounded-lg px-1 py-2 text-sm text-brand-text">
            Suono dei messaggi
            <input
              type="checkbox"
              className="h-4 w-4 accent-violet-600"
              checked={bozza.notifiche}
              onChange={(e) => setBozza({ ...bozza, notifiche: e.target.checked })}
            />
          </label>
          <div className="flex items-center justify-between gap-2 rounded-lg px-1 py-2 text-sm text-brand-text">
            <span className="min-w-0">Tono</span>
            <div className="flex items-center gap-2">
              <select
                className="input-field max-w-[190px] py-1.5 text-xs"
                value={bozza.tono}
                onChange={(e) => setBozza({ ...bozza, tono: e.target.value })}
              >
                {TONI.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.nome}
                  </option>
                ))}
              </select>
              <button
                type="button"
                className="btn-ghost px-2 py-1.5 text-xs"
                title="Ascolta il tono"
                onClick={() => suonaTono(bozza.tono, bozza.volume)}
              >
                ▶
              </button>
            </div>
          </div>
          <div className="flex items-center justify-between gap-3 rounded-lg px-1 py-2 text-sm text-brand-text">
            <span className="shrink-0">Volume</span>
            <input
              type="range"
              min={0}
              max={1}
              step={0.1}
              value={bozza.volume}
              onChange={(e) => setBozza({ ...bozza, volume: Number(e.target.value) })}
              className="flex-1 accent-violet-600"
            />
          </div>
          <label className="flex items-center justify-between rounded-lg px-1 py-2 text-sm text-brand-text">
            Vibrazione (se il telefono lo permette)
            <input
              type="checkbox"
              className="h-4 w-4 accent-violet-600"
              checked={bozza.vibrazione}
              onChange={(e) => setBozza({ ...bozza, vibrazione: e.target.checked })}
            />
          </label>
          <label className="flex items-center justify-between rounded-lg px-1 py-2 text-sm text-brand-text">
            Anteprima del messaggio nella notifica
            <input
              type="checkbox"
              className="h-4 w-4 accent-violet-600"
              checked={bozza.anteprima}
              onChange={(e) => setBozza({ ...bozza, anteprima: e.target.checked })}
            />
          </label>
          <div className="rounded-lg px-1 py-2">
            <div className="flex items-center justify-between text-sm text-brand-text">
              Silenzio notturno
              <input
                type="checkbox"
                className="h-4 w-4 accent-violet-600"
                checked={!!bozza.silenzioDa && !!bozza.silenzioA}
                onChange={(e) =>
                  setBozza({
                    ...bozza,
                    silenzioDa: e.target.checked ? '22:00' : '',
                    silenzioA: e.target.checked ? '07:00' : '',
                  })
                }
              />
            </div>
            {!!bozza.silenzioDa && (
              <div className="mt-2 flex items-center gap-2 text-xs text-brand-muted">
                dalle
                <input
                  type="time"
                  className="input-field py-1 text-xs"
                  value={bozza.silenzioDa}
                  onChange={(e) => setBozza({ ...bozza, silenzioDa: e.target.value })}
                />
                alle
                <input
                  type="time"
                  className="input-field py-1 text-xs"
                  value={bozza.silenzioA}
                  onChange={(e) => setBozza({ ...bozza, silenzioA: e.target.value })}
                />
              </div>
            )}
          </div>
        </div>

        {/* Notifiche di sistema (push) a app chiusa. */}
        <h3 className="mt-5 text-xs font-semibold uppercase tracking-wider text-brand-muted">Notifiche a app chiusa</h3>
        <p className="mt-1 px-1 text-xs leading-snug text-brand-muted">{etichettaPush}</p>
        {pushState === 'on' && onDisattivaPush && (
          <button type="button" className="btn-ghost mt-2 w-full text-xs" onClick={onDisattivaPush}>
            Disattiva le notifiche a app chiusa
          </button>
        )}

        {/* Sblocco con impronta: serratura locale del dispositivo, la sessione
         * resta valida e il vero controllo dell'identita' resta server-side. */}
        <h3 className="mt-5 text-xs font-semibold uppercase tracking-wider text-brand-muted">Sblocco con impronta</h3>
        <div className="mt-2 rounded-xl border border-brand-border p-3">
          {improntaAttiva ? (
            <div className="flex items-center justify-between gap-2">
              <div className="min-w-0 text-sm text-brand-text">
                <div>✅ Attiva</div>
                <div className="text-xs text-brand-muted">Al rientro l&apos;app chiede il dito invece della password</div>
              </div>
              <button type="button" className="btn-ghost shrink-0 px-2.5 py-1.5 text-xs" onClick={onRimuoviImpronta}>
                Disattiva
              </button>
            </div>
          ) : (
            <div>
              <p className="text-xs leading-snug text-brand-muted">
                Al prossimo rientro l&apos;app chiede il dito (o il volto) prima di mostrare le chat: comodo per te, inutile
                per chi prende il telefono.
              </p>
              <SbloccoImprontaBottone onAttiva={onAttivaImpronta} />
            </div>
          )}
        </div>

        {/* G1: Calendario Google personale (sola lettura, token solo sul server). */}
        <h3 className="mt-5 text-xs font-semibold uppercase tracking-wider text-brand-muted">Calendario Google</h3>
        <div className="mt-2 rounded-xl border border-brand-border p-3">
          {google.connesso ? (
            <div className="flex items-center justify-between gap-2">
              <div className="min-w-0 text-sm text-brand-text">
                <div>✅ Collegato</div>
                <div className="truncate text-xs text-brand-muted">{google.email}</div>
              </div>
              <button
                type="button"
                className="btn-ghost shrink-0 px-2.5 py-1.5 text-xs"
                disabled={googleOccupato}
                onClick={onScollegaGoogle}
              >
                Scollega
              </button>
            </div>
          ) : (
            <div>
              <p className="text-xs leading-snug text-brand-muted">
                Collega il tuo calendario: il bot ti avvisa in una chat privata dei tuoi impegni in arrivo. Sola lettura,
                solo il tuo calendario, disconnessione con un tap.
              </p>
              <button type="button" className="btn-primary mt-2 w-full text-sm" disabled={googleOccupato} onClick={onCollegaGoogle}>
                {googleOccupato ? 'Attendi…' : '📅 Collega Google'}
              </button>
              <button
                type="button"
                className="btn-ghost mt-1 w-full text-xs"
                disabled={googleOccupato}
                onClick={onRicaricaGoogle}
              >
                Ho completato il consenso: verifica
              </button>
            </div>
          )}
        </div>

        <div className="mt-5 flex justify-end gap-2">
          <button type="button" className="btn-ghost" onClick={onChiudi}>
            Annulla
          </button>
          <button type="button" className="btn-primary" onClick={salva}>
            Salva
          </button>
        </div>
      </div>
    </div>
  );
}

/* Pulsante di attivazione dell'impronta con esito locale (il browser chiede
 * il dito subito, dentro il gesto del tap). */
function SbloccoImprontaBottone({ onAttiva }: { onAttiva: () => Promise<string | null> }) {
  const [stato, setStato] = useState<string | null>(null);
  const [occupato, setOccupato] = useState(false);

  async function attiva() {
    setOccupato(true);
    setStato(null);
    const errore = await onAttiva();
    setOccupato(false);
    setStato(errore || 'Attivata: al prossimo rientro metti il dito ed entri.');
  }

  return (
    <div>
      <button type="button" className="btn-primary mt-2 w-full text-sm" disabled={occupato} onClick={() => void attiva()}>
        {occupato ? 'Attendi…' : '👆 Attiva lo sblocco con impronta'}
      </button>
      {stato && <p className="mt-1 px-1 text-xs leading-snug text-brand-muted">{stato}</p>}
    </div>
  );
}

/* Serratura a tutto schermo: al rientro con sessione salvata e impronta
 * attiva l'app aspetta il dito. Fallback onesto: ripartire dal login con
 * la password (la sessione locale viene scartata). */
function SerraturaImpronta({
  negata,
  onProva,
  onPassword,
}: {
  negata: boolean;
  onProva: () => void;
  onPassword: () => void;
}) {
  return (
    <div className="flex min-h-[100dvh] flex-col items-center justify-center gap-7 bg-gradient-to-br from-violet-900 via-violet-950 to-[#1e1b4b] px-4 v6-chat-shell">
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
      <div className="flex h-24 w-24 items-center justify-center rounded-full border border-white/15 bg-white/5 text-5xl">
        👆
      </div>
      <p className="max-w-xs text-center text-sm text-white/70">
        {negata
          ? 'Impronta non riconosciuta: riprova, oppure rientra con la password.'
          : 'Metti il dito per entrare in V6 Chat.'}
      </p>
      <div className="flex w-full max-w-xs flex-col gap-2">
        <button type="button" className="btn-primary w-full" onClick={onProva}>
          Sblocca con l&apos;impronta
        </button>
        <button type="button" className="btn-ghost w-full text-white/70" onClick={onPassword}>
          Usa la password
        </button>
      </div>
    </div>
  );
}

/* ── Icone e righe con azioni a scorrimento ────────────────────────────── */

function IconaArchivio({ className = 'h-4 w-4' }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" className={className} fill="none" stroke="currentColor" strokeWidth="2">
      <path
        strokeLinecap="round"
        strokeLinejoin="round"
        d="M3 7h18M5 7v12a2 2 0 002 2h10a2 2 0 002-2V7M4 3h16a1 1 0 011 1v2a1 1 0 01-1 1H4a1 1 0 01-1-1V4a1 1 0 011-1zM10 12h4"
      />
    </svg>
  );
}

function IconaElimina({ className = 'h-4 w-4' }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" className={className} fill="none" stroke="currentColor" strokeWidth="2">
      <path
        strokeLinecap="round"
        strokeLinejoin="round"
        d="M4 7h16M10 11v6M14 11v6M6 7l1 13a2 2 0 002 2h6a2 2 0 002-2l1-13M9 7V5a2 2 0 012-2h2a2 2 0 012 2v2"
      />
    </svg>
  );
}

function IconaRipristina({ className = 'h-4 w-4' }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" className={className} fill="none" stroke="currentColor" strokeWidth="2">
      <path strokeLinecap="round" strokeLinejoin="round" d="M3 12a9 9 0 109-9 9.75 9.75 0 00-6.74 2.74L3 8M3 3v5h5" />
    </svg>
  );
}

/* Avatar della riga chat: il gruppo (piu' di 2 membri) ha l'icona dedicata,
 * la chat 1:1 mostra l'avatar della persona. */
function AvatarChatRiga({ room }: { room: RoomInfo }) {
  if ((room.memberCount || 0) > 2) {
    return (
      <span
        className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-white/10 text-violet-300"
        title="Gruppo"
      >
        <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2">
          <path
            strokeLinecap="round"
            strokeLinejoin="round"
            d="M17 20h5v-2a3 3 0 00-5.356-1.857M17 20H7m10 0v-2c0-.656-.126-1.283-.356-1.857M7 20H2v-2a3 3 0 015.356-1.857M7 20v-2c0-.656.126-1.283.356-1.857m0 0a5.002 5.002 0 019.288 0M15 7a3 3 0 11-6 0 3 3 0 016 0zm6 3a2 2 0 11-4 0 2 2 0 014 0zM7 10a2 2 0 11-4 0 2 2 0 014 0z"
          />
        </svg>
      </span>
    );
  }
  return <Avatar userId={room.id} size="sm" />;
}

/* Riga di elenco con azioni a scorrimento (stile WhatsApp): trascina a destra
 * per la prima azione, a sinistra per la seconda. Pointer Events: funziona col
 * dito e col mouse; touch-action pan-y lascia lo scroll verticale al browser.
 * La soglia e' la larghezza di un pollice circa. */
const SOGLIA_SWIPE = 72;

function RigaSwip({
  children,
  onDestra,
  onSinistra,
  sfondoDestra,
  sfondoSinistra,
}: {
  children: ReactNode;
  onDestra: () => void;
  onSinistra?: () => void;
  sfondoDestra: ReactNode;
  sfondoSinistra?: ReactNode;
}) {
  const [dx, setDx] = useState(0);
  const trascina = useRef({ attivo: false, x0: 0, mosso: false });

  function giu(e: ReactPointerEvent) {
    if (e.button !== 0) return;
    trascina.current = { attivo: true, x0: e.clientX, mosso: false };
  }
  function muovi(e: ReactPointerEvent) {
    if (!trascina.current.attivo) return;
    const d = e.clientX - trascina.current.x0;
    if (Math.abs(d) > 10) trascina.current.mosso = true;
    /* senza azione a sinistra la riga non si allontana oltre poco */
    const ampiezza = onSinistra ? SOGLIA_SWIPE * 1.4 : SOGLIA_SWIPE * 0.4;
    setDx(Math.max(-ampiezza, Math.min(ampiezza, d)));
  }
  function su(e: ReactPointerEvent) {
    if (!trascina.current.attivo) return;
    trascina.current.attivo = false;
    const d = e.clientX - trascina.current.x0;
    setDx(0);
    if (d >= SOGLIA_SWIPE) onDestra();
    else if (d <= -SOGLIA_SWIPE && onSinistra) onSinistra();
  }
  function annulla() {
    if (!trascina.current.attivo) return;
    trascina.current.attivo = false;
    trascina.current.mosso = false;
    setDx(0);
  }
  const progDx = Math.min(1, Math.max(0, dx / SOGLIA_SWIPE));
  const progSx = onSinistra ? Math.min(1, Math.max(0, -dx / SOGLIA_SWIPE)) : 0;
  return (
    <div
      className="relative overflow-hidden rounded-lg"
      style={{ touchAction: 'pan-y' }}
      onPointerDown={giu}
      onPointerMove={muovi}
      onPointerUp={su}
      onPointerCancel={annulla}
      onPointerLeave={annulla}
    >
      <div
        className="absolute inset-y-0 left-0 flex items-center rounded-lg bg-emerald-600 px-4 text-white"
        style={{ opacity: progDx }}
      >
        {sfondoDestra}
      </div>
      {onSinistra && (
        <div
          className="absolute inset-y-0 right-0 flex items-center rounded-lg bg-red-600 px-4 text-white"
          style={{ opacity: progSx }}
        >
          {sfondoSinistra}
        </div>
      )}
      <div
        style={{ transform: `translateX(${dx}px)` }}
        onClickCapture={(e) => {
          /* dopo un trascinamento il "click" e' solo il rilascio del gesto */
          if (trascina.current.mosso) {
            e.preventDefault();
            e.stopPropagation();
            trascina.current.mosso = false;
          }
        }}
      >
        {children}
      </div>
    </div>
  );
}

/* Conferma di eliminazione chat: dialog PWA-safe (il window.confirm nativo
 * e' soppresso in modalita' standalone, come gia' per il prompt). */
function ConfermaEliminaChatDialog({
  nome,
  superadmin,
  onChiudi,
  onConferma,
  onEliminaPerTutti,
}: {
  nome: string;
  superadmin?: boolean;
  onChiudi: () => void;
  onConferma: () => Promise<void>;
  onEliminaPerTutti?: () => Promise<void>;
}) {
  const [elimino, setElimino] = useState(false);
  const [tutti, setTutti] = useState(false);
  const [errore, setErrore] = useState<string | null>(null);

  async function conferma() {
    if (elimino) return;
    setErrore(null);
    setElimino(true);
    try {
      await onConferma();
    } catch (err) {
      setErrore(err instanceof Error ? err.message : 'Eliminazione non riuscita');
      setElimino(false);
    }
  }

  /* Doppia conferma per il purge: il primo tocco arma il pulsante. */
  async function confermaTutti() {
    if (elimino || !onEliminaPerTutti) return;
    if (!tutti) {
      setTutti(true);
      return;
    }
    setErrore(null);
    setElimino(true);
    try {
      await onEliminaPerTutti();
    } catch (err) {
      setErrore(err instanceof Error ? err.message : 'Eliminazione per tutti non riuscita');
      setElimino(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 p-0 sm:items-center sm:p-6" onClick={onChiudi}>
      <div className="card-surface w-full max-w-md rounded-b-none p-6 sm:rounded-2xl" onClick={(e) => e.stopPropagation()}>
        <h2 className="text-lg font-bold text-violet-900">Eliminare la chat?</h2>
        <p className="mt-1 text-sm text-brand-muted">
          «{nome}» esce dal tuo elenco e non riceverai più i suoi messaggi. La controparte conserva
          la sua copia: se ti riscrive, la chat ricompare.
        </p>
        {errore && <p className="mt-3 text-sm text-red-600">{errore}</p>}
        {superadmin && onEliminaPerTutti && (
          <div className="mt-4 rounded-xl border border-red-200 bg-red-50 p-3">
            <p className="text-xs font-semibold text-red-700">Sei il super amministratore</p>
            <p className="mt-1 text-xs leading-snug text-red-600/90">
              Puoi cancellare «{nome}» per TUTTI i membri, messaggi compresi: operazione irreversibile e tracciata
              nell&apos;audit della sicurezza.
            </p>
            <button
              type="button"
              className="btn-ghost mt-2 w-full border-red-300 text-xs text-red-700 hover:bg-red-100"
              onClick={() => void confermaTutti()}
              disabled={elimino}
            >
              {elimino && tutti ? 'Elimino per tutti…' : tutti ? 'Sì, elimina per TUTTI' : 'Elimina per tutti'}
            </button>
          </div>
        )}
        <div className="mt-5 flex justify-end gap-2">
          <button type="button" className="btn-ghost" onClick={onChiudi} disabled={elimino}>
            Annulla
          </button>
          <button
            type="button"
            className="btn-primary"
            style={{ backgroundColor: '#dc2626' }}
            onClick={() => void conferma()}
            disabled={elimino}
          >
            {elimino && !tutti ? 'Elimino…' : 'Elimina chat'}
          </button>
        </div>
      </div>
    </div>
  );
}

/* Nuovo gruppo (stile WhatsApp): nome del gruppo + membri scelti dalla
 * rubrica azienda. La chat nasce autonoma (fuori dai tavoli) e compare
 * nell'elenco "Chat" della sidebar. */
function NuovoGruppoDialog({
  chi,
  onChiudi,
  onCrea,
}: {
  chi: ChiSono;
  onChiudi: () => void;
  onCrea: (nome: string, invitati: string[]) => Promise<void>;
}) {
  const [nome, setNome] = useState('');
  const [ricerca, setRicerca] = useState('');
  const [selezionati, setSelezionati] = useState<Set<string>>(new Set());
  const [errore, setErrore] = useState<string | null>(null);
  const [creando, setCreando] = useState(false);
  const contatti = (chi.contatti || [])
    .filter((c) => c.utente !== undefined)
    .filter((c) => localpart(c.utente) !== localpart(chi.utente));
  const filtrati = ricerca.trim()
    ? contatti.filter((c) => displayName(c.utente).toLowerCase().includes(ricerca.trim().toLowerCase()))
    : contatti;

  function toggle(id: string) {
    setSelezionati((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  async function crea() {
    if (!nome.trim() || creando) return;
    setErrore(null);
    setCreando(true);
    try {
      await onCrea(nome.trim(), Array.from(selezionati));
    } catch (err) {
      setErrore(err instanceof Error ? err.message : 'Creazione non riuscita');
      setCreando(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 p-0 sm:items-center sm:p-6" onClick={onChiudi}>
      <div className="card-surface w-full max-w-md rounded-b-none p-6 sm:rounded-2xl" onClick={(e) => e.stopPropagation()}>
        <h2 className="text-lg font-bold text-violet-900">Nuovo gruppo</h2>
        <p className="mt-1 text-sm text-brand-muted">Dai un nome al gruppo e scegli chi far entrare.</p>
        <div className="mt-4">
          <label htmlFor="gruppo-nome" className="mb-1 block text-sm font-medium text-violet-900">
            Nome del gruppo
          </label>
          <input
            id="gruppo-nome"
            type="text"
            className="input-field"
            placeholder="Es. Cantieri Lombardia"
            value={nome}
            onChange={(e) => setNome(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') void crea();
            }}
            maxLength={80}
            autoFocus
          />
        </div>
        {/* Partecipanti: sempre visibile, con ricerca e contatore. */}
        <div className="mt-3">
          <div className="mb-1.5 flex items-center justify-between">
            <span className="text-sm font-medium text-violet-900">Partecipanti</span>
            {selezionati.size > 0 && (
              <span className="rounded-full bg-violet-600/10 px-2 py-0.5 text-[11px] font-semibold text-violet-600">
                {selezionati.size} selezionat{selezionati.size === 1 ? 'o' : 'i'}
              </span>
            )}
          </div>
          {contatti.length > 0 ? (
            <>
              <input
                type="text"
                className="input-field mb-2 py-1.5 text-sm"
                placeholder="Cerca un collega…"
                value={ricerca}
                onChange={(e) => setRicerca(e.target.value)}
              />
              <div className="max-h-44 space-y-1 overflow-y-auto rounded-lg border border-brand-border p-2">
                {filtrati.length === 0 && (
                  <p className="px-2 py-1.5 text-xs text-brand-muted">Nessun collega trovato per “{ricerca.trim()}”.</p>
                )}
                {filtrati.map((c) => (
                <label
                  key={c.utente}
                  className="flex cursor-pointer items-center gap-2.5 rounded-lg px-2 py-1.5 text-sm transition hover:bg-violet-900/5"
                >
                  <input
                    type="checkbox"
                    checked={selezionati.has(c.utente)}
                    onChange={() => toggle(c.utente)}
                    className="h-4 w-4 accent-violet-600"
                  />
                  <span className="min-w-0 flex-1 truncate text-brand-text">{displayName(c.utente)}</span>
                  <span
                    className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                      c.ruolo === 'admin' ? 'bg-violet-900/10 text-violet-900' : 'bg-violet-600/10 text-violet-600'
                    }`}
                  >
                    {etichettaRuolo(c.ruolo)}
                  </span>
                </label>
                ))}
              </div>
              <p className="mt-1 px-1 text-[11px] text-brand-muted">
                Puoi anche crearlo vuoto e invitare le persone dopo.
              </p>
            </>
          ) : (
            <p className="rounded-lg border border-brand-border px-2.5 py-2 text-xs text-brand-muted">
              Nessun altro collega in rubrica per ora: il gruppo parte con te, potrai invitare dopo.
            </p>
          )}
        </div>
        {errore && <p className="mt-3 text-sm text-red-600">{errore}</p>}
        <div className="mt-5 flex justify-end gap-2">
          <button type="button" className="btn-ghost" onClick={onChiudi} disabled={creando}>
            Annulla
          </button>
          <button type="button" className="btn-primary" onClick={() => void crea()} disabled={!nome.trim() || creando}>
            {creando ? 'Creazione…' : 'Crea gruppo'}
          </button>
        </div>
      </div>
    </div>
  );
}

function NuovoTavoloDialog({ chi, onChiudi, onCrea }: NuovoTavoloDialogProps) {
  const [nome, setNome] = useState('');
  const [descrizione, setDescrizione] = useState('');
  const [selezionati, setSelezionati] = useState<Set<string>>(new Set());
  const [esternoAttivo, setEsternoAttivo] = useState(false);
  const [esternoNome, setEsternoNome] = useState('');
  const [esternoPass, setEsternoPass] = useState(() => generaPassword());
  const [contatto, setContatto] = useState<ContattoTelefono | null>(null);
  const [rubricaOk, setRubricaOk] = useState(false);
  const [errore, setErrore] = useState<string | null>(null);
  const [creando, setCreando] = useState(false);

  /* La rubrica del telefono esiste solo su Chrome/Android: la verifichiamo
   * al mount per non creare differenze di hydration con il rendering server. */
  useEffect(() => {
    setRubricaOk(rubricaDisponibile());
  }, []);

  const contatti = chi?.contatti || [];

  function toggle(id: string) {
    setSelezionati((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  /* Sceglie la controparte dalla rubrica del telefono: precompila il nome
   * utente dell'account (derivato da email o nome) e tiene email/telefono
   * per inviare le credenziali con un tap. */
  async function scegliDallaRubrica() {
    const c = await scegliContattoTelefono();
    if (!c) return;
    setContatto(c);
    const utente = nomeUtenteDaContatto(c.nome, c.email);
    if (utente) setEsternoNome(utente);
  }

  async function crea() {
    if (!nome.trim() || creando) return;
    setErrore(null);
    setCreando(true);
    try {
      await onCrea({
        nome: nome.trim(),
        descrizione: descrizione.trim(),
        invitati: Array.from(selezionati),
        esterno:
          esternoAttivo && esternoNome.trim()
            ? { nome: esternoNome.trim().toLowerCase(), password: esternoPass }
            : undefined,
        tipo: esternoAttivo ? 'bianco' : undefined,
      });
    } catch (err) {
      setErrore(err instanceof Error ? err.message : 'Creazione non riuscita');
      setCreando(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 p-0 sm:items-center sm:p-6" onClick={onChiudi}>
      <div
        className="card-surface max-h-[90vh] w-full max-w-md overflow-y-auto rounded-b-none p-6 sm:rounded-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <h2 className="text-lg font-bold text-violet-900">Nuovo tavolo</h2>
        <p className="mt-1 text-sm text-brand-muted">
          Privato e solo su invito: chi non è invitato non sa che esiste. Solo tu e l&apos;amministrazione potrete
          invitare altre persone.
        </p>

        <div className="mt-4 space-y-3">
          <div>
            <label htmlFor="tavolo-nome" className="mb-1 block text-sm font-medium text-violet-900">
              Nome del tavolo
            </label>
            <input
              id="tavolo-nome"
              type="text"
              className="input-field"
              placeholder="Es. Trattativa Rossi"
              value={nome}
              onChange={(e) => setNome(e.target.value)}
              maxLength={80}
              autoFocus
            />
          </div>
          <div>
            <label htmlFor="tavolo-desc" className="mb-1 block text-sm font-medium text-violet-900">
              Descrizione (facoltativa)
            </label>
            <input
              id="tavolo-desc"
              type="text"
              className="input-field"
              placeholder="Di cosa si occupa questo tavolo"
              value={descrizione}
              onChange={(e) => setDescrizione(e.target.value)}
              maxLength={160}
            />
          </div>

          {contatti.length > 0 && (
            <div>
              <div className="mb-1.5 text-sm font-medium text-violet-900">Aggiungi dall&apos;azienda</div>
              <div className="max-h-40 space-y-1 overflow-y-auto rounded-lg border border-brand-border p-2">
                {contatti
                  .filter((c) => c.utente !== undefined)
                  .filter((c) => localpart(c.utente) !== localpart(chi?.utente || ''))
                  .map((c) => (
                    <label
                      key={c.utente}
                      className="flex cursor-pointer items-center gap-2.5 rounded-lg px-2 py-1.5 text-sm transition hover:bg-violet-900/5"
                    >
                      <input
                        type="checkbox"
                        checked={selezionati.has(c.utente)}
                        onChange={() => toggle(c.utente)}
                        className="h-4 w-4 accent-violet-600"
                      />
                      <span className="min-w-0 flex-1 truncate text-brand-text">{displayName(c.utente)}</span>
                      <span
                        className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                          c.ruolo === 'admin' ? 'bg-violet-900/10 text-violet-900' : 'bg-violet-600/10 text-violet-600'
                        }`}
                      >
                        {etichettaRuolo(c.ruolo)}
                      </span>
                    </label>
                  ))}
              </div>
            </div>
          )}

          {chi?.puoCreareEsterni && (
            <div className="rounded-xl border border-brand-border bg-violet-50/60 p-3">
              <label className="flex cursor-pointer items-center gap-2.5 text-sm font-medium text-violet-900">
                <input
                  type="checkbox"
                  checked={esternoAttivo}
                  onChange={(e) => setEsternoAttivo(e.target.checked)}
                  className="h-4 w-4 accent-violet-600"
                />
                Controparte esterna (tavolo bianco)
              </label>
              {esternoAttivo && (
                <div className="mt-3 space-y-2.5">
                  <p className="text-xs leading-snug text-brand-muted">
                    L&apos;account della controparte viene creato ora e invitato solo in questo tavolo: non vedrà
                    nessun altro tavolo e non potrà invitare nessuno.
                  </p>
                  {rubricaOk && (
                    <button
                      type="button"
                      onClick={() => void scegliDallaRubrica()}
                      className="btn-ghost w-full justify-center text-sm"
                    >
                      <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2">
                        <path
                          strokeLinecap="round"
                          strokeLinejoin="round"
                          d="M3 7v10a2 2 0 002 2h14a2 2 0 002-2V9a2 2 0 00-2-2h-6l-2-2H5a2 2 0 00-2 2z"
                        />
                      </svg>
                      Scegli dalla rubrica del telefono
                    </button>
                  )}
                  {contatto && (
                    <div className="flex items-center gap-2 rounded-lg bg-violet-900/5 px-3 py-2 text-sm">
                      <span className="min-w-0 truncate font-medium text-violet-900">
                        {contatto.nome || contatto.email || contatto.tel}
                      </span>
                      {contatto.email && contatto.email !== contatto.nome && (
                        <span className="min-w-0 truncate text-xs text-brand-muted">{contatto.email}</span>
                      )}
                      <button
                        type="button"
                        onClick={() => setContatto(null)}
                        className="ml-auto shrink-0 text-xs text-brand-muted hover:text-violet-900"
                      >
                        Rimuovi
                      </button>
                    </div>
                  )}
                  <input
                    type="text"
                    className="input-field"
                    placeholder="nome.utente (es. rossi.rossi)"
                    value={esternoNome}
                    onChange={(e) => setEsternoNome(e.target.value)}
                    maxLength={40}
                  />
                  <div className="flex items-center gap-2">
                    <input
                      type="text"
                      className="input-field font-mono text-sm"
                      value={esternoPass}
                      onChange={(e) => setEsternoPass(e.target.value)}
                      maxLength={40}
                    />
                    <button
                      type="button"
                      onClick={() => setEsternoPass(generaPassword())}
                      className="btn-ghost shrink-0 px-2.5 py-2 text-xs"
                      title="Genera una nuova password"
                    >
                      ⟳
                    </button>
                  </div>
                  <p className="text-xs text-brand-muted">
                    Comunica queste credenziali alla controparte con un canale sicuro: le serviranno per accedere.
                  </p>
                  {contatto && (contatto.email || contatto.tel) && (
                    <div className="flex flex-wrap gap-2">
                      {contatto.email && (
                        <a
                          className="btn-ghost px-3 py-2 text-xs"
                          href={`mailto:${contatto.email}?subject=${encodeURIComponent(
                            'Le tue credenziali V6 Chat',
                          )}&body=${encodeURIComponent(testoCredenziali(esternoNome, esternoPass))}`}
                        >
                          ✉️ Invia per email
                        </a>
                      )}
                      {contatto.tel && (
                        <a
                          className="btn-ghost px-3 py-2 text-xs"
                          href={`https://wa.me/${contatto.tel.replace(/[^0-9]/g, '')}?text=${encodeURIComponent(
                            testoCredenziali(esternoNome, esternoPass),
                          )}`}
                          target="_blank"
                          rel="noreferrer"
                        >
                          WhatsApp
                        </a>
                      )}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {errore && (
            <div className="rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-sm text-red-700">{errore}</div>
          )}

          <div className="flex gap-2 pt-1">
            <button type="button" onClick={onChiudi} className="btn-ghost flex-1" disabled={creando}>
              Annulla
            </button>
            <button
              type="button"
              onClick={() => void crea()}
              className="btn-primary flex-1"
              disabled={!nome.trim() || creando || (esternoAttivo && !esternoNome.trim())}
            >
              {creando ? 'Creazione…' : 'Crea il tavolo'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

interface OrganizzazioneDialogProps {
  chi: ChiSono | null;
  token: string;
  onChiudi: () => void;
  onAssegnato: () => void;
}

/* Pannello Organizzazione (super amministratore e amministratori di reparto):
 * per ogni admin/chief quanti tavoli ha e quante chat contengono (le
 * statistiche arrivano dal server via admin API Synapse; se il bot non e'
 * configurato si vedono solo i ruoli, che bastano per assegnarli). L'assegna
 * ruolo scrive nel registro su Synapse: il server valida la matrice
 * (superadmin tutto ovunque, admin solo chief/agente/esterno del proprio
 * reparto) e blocca l'auto-modifica. */
function OrganizzazioneDialog({ chi, token, onChiudi, onAssegnato }: OrganizzazioneDialogProps) {
  const statistiche = chi?.organizzazione?.utenti;
  const righe: UtenteOrganizzazione[] =
    statistiche ||
    (chi?.contatti || []).map((c) => ({ utente: c.utente, ruolo: c.ruolo, reparto: c.reparto, tavoli: null, chat: null }));

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 p-0 sm:items-center sm:p-6" onClick={onChiudi}>
      <div
        className="card-surface max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-b-none p-6 sm:rounded-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <h2 className="text-lg font-bold text-violet-900">Organizzazione</h2>
        <p className="mt-1 text-sm text-brand-muted">
          {chi?.ruolo === 'superadmin'
            ? 'Vedi tutti i reparti: assegni ogni ruolo a chiunque, compresi gli amministratori di reparto.'
            : 'Vedi il tuo reparto: assegni i ruoli chief, agente e controparte al suo interno.'}
        </p>

        {!statistiche && (
          <div className="mt-3 rounded-lg border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-xs leading-snug text-amber-800">
            Le statistiche tavoli/chat non sono disponibili: serve il bot V6 Chat (token server admin) configurato sul
            servizio API. L&apos;assegnazione dei ruoli funziona comunque.
          </div>
        )}

        {righe.length === 0 ? (
          <div className="card-surface mt-4 p-6 text-center text-sm text-brand-muted">
            Nessun utente nel registro, per ora.
          </div>
        ) : (
          <div className="mt-4 space-y-2">
            {righe.map((v) => (
              <RigaOrganizzazione
                key={v.utente}
                voce={v}
                mioUtente={chi?.utente || ''}
                ruoloRichiedente={chi?.ruolo || 'agente'}
                token={token}
                onAssegnato={onAssegnato}
              />
            ))}
          </div>
        )}

        {chi?.puoGestireRuoli && (
          <CreaUtentePanel chi={chi} token={token} onCreato={onAssegnato} />
        )}

        {chi?.ruolo === 'superadmin' && (
          <AiRepartiPanel chi={chi} token={token} onSalvato={onAssegnato} />
        )}

        <SezioneAudit chi={chi} token={token} />

        <div className="mt-4 flex justify-end">
          <button type="button" onClick={onChiudi} className="btn-ghost">
            Chiudi
          </button>
        </div>
      </div>
    </div>
  );
}

interface CreaUtentePanelProps {
  chi: ChiSono;
  token: string;
  onCreato: () => void;
}

/* Crea un nuovo utente interno: nome utente ed email si possono prendere da
 * un contatto del telefono (se c'e' la rubrica) o scriverli a mano; la
 * password si genera e si puo' rigenerare. Con l'email le credenziali
 * partono da sole verso il nuovo agente. */
function CreaUtentePanel({ chi, token, onCreato }: CreaUtentePanelProps) {
  const [nome, setNome] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState(() => generaPassword());
  const [ruolo, setRuolo] = useState<Ruolo>('agente');
  const [reparto, setReparto] = useState('');
  const [azienda, setAzienda] = useState('');
  const [creando, setCreando] = useState(false);
  const [esito, setEsito] = useState<{ ok: boolean; testo: string } | null>(null);
  const [rubricaOk] = useState(() => rubricaDisponibile());

  const opzioni = ruoliAssegnabili(chi.ruolo).filter((r) => r === 'agente' || r === 'chief' || r === 'admin');
  const serveReparto = ruolo === 'admin' || ruolo === 'chief';
  const valido = nome.trim().length >= 2 && (!serveReparto || reparto.trim().length > 0) && password.length >= 8;

  async function daiContatti() {
    const c = await scegliContattoTelefono();
    if (!c) return;
    const username = nomeUtenteDaContatto(c.nome, c.email);
    if (username) setNome(username);
    if (c.email) setEmail(c.email);
  }

  async function salva() {
    if (creando || !valido) return;
    setCreando(true);
    setEsito(null);
    const res = await creaAgente(token, {
      nome: nome.trim(),
      password,
      email: email.trim() || undefined,
      ruolo,
      reparto: serveReparto ? reparto.trim() : '',
      azienda: azienda.trim() || undefined,
    });
    setCreando(false);
    if (res.ok && res.utente) {
      setEsito({
        ok: true,
        testo:
          email.trim() && res.emailInviata
            ? `Account creato: credenziali inviate via email a ${email.trim()}.`
            : `Account creato: ${res.utente.replace(/^@/, '').split(':')[0]} / ${res.password || password}`,
      });
      setNome('');
      setEmail('');
      setPassword(generaPassword());
      setRuolo('agente');
      setReparto('');
      setAzienda('');
      onCreato();
    } else {
      setEsito({ ok: false, testo: res.error || 'Creazione non riuscita' });
    }
  }

  return (
    <div className="rounded-xl border border-brand-border p-4">
      <h3 className="text-sm font-bold text-violet-900">Crea nuovo utente</h3>
      <p className="mt-1 text-xs leading-snug text-brand-muted">
        Prendi nome ed email dalla rubrica del telefono o scrivili a mano: l&apos;account viene creato subito e, con
        l&apos;email, le credenziali partono da sole.
      </p>

      {rubricaOk && (
        <button type="button" onClick={daiContatti} className="btn-ghost mt-3 w-full">
          📇 Scegli dai contatti del telefono
        </button>
      )}

      <div className="mt-3 grid gap-2.5">
        <input
          type="text"
          className="input-field"
          placeholder="Nome utente (es. marco.rossi)"
          value={nome}
          onChange={(e) => setNome(e.target.value.toLowerCase())}
          maxLength={40}
        />
        <input
          type="email"
          className="input-field"
          placeholder="Email per le credenziali (opzionale)"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          maxLength={120}
        />
        <div className="flex gap-2">
          <input
            type="text"
            className="input-field flex-1 font-mono text-sm"
            placeholder="Password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            maxLength={40}
          />
          <button type="button" onClick={() => setPassword(generaPassword())} className="btn-ghost shrink-0">
            ↻
          </button>
        </div>
        <div className="flex gap-2">
          <input
            type="text"
            className="input-field flex-1"
            placeholder="Azienda (per il potere di firma V6 Sign, opzionale)"
            value={azienda}
            onChange={(e) => setAzienda(e.target.value)}
            maxLength={120}
          />
        </div>
        <AiutoAzienda token={token} azienda={azienda} />
        <div className="flex gap-2">
          <select value={ruolo} onChange={(e) => setRuolo(e.target.value as Ruolo)} className="input-field w-auto flex-1 py-2 text-sm">
            {opzioni.map((r) => (
              <option key={r} value={r}>
                {etichettaRuolo(r)}
              </option>
            ))}
          </select>
          {serveReparto && (
            <input
              type="text"
              className="input-field flex-1"
              placeholder="Reparto"
              value={reparto}
              onChange={(e) => setReparto(e.target.value)}
              maxLength={40}
            />
          )}
        </div>
      </div>

      <button type="button" onClick={salva} disabled={!valido || creando} className="btn-primary mt-3 w-full disabled:opacity-50">
        {creando ? 'Creazione…' : 'Crea e invia credenziali'}
      </button>

      {esito && (
        <div
          className={`mt-2.5 rounded-lg px-3 py-2 text-xs leading-snug ${
            esito.ok ? 'bg-violet-600/10 text-violet-900' : 'bg-red-500/10 text-red-700'
          }`}
        >
          {esito.testo}
        </div>
      )}
    </div>
  );
}

interface RigaOrganizzazioneProps {
  voce: UtenteOrganizzazione;
  mioUtente: string;
  ruoloRichiedente: Ruolo;
  token: string;
  onAssegnato: () => void;
}

/* Aiuto sulla grafia dell'azienda: chiede al server se quella scritta
 * corrisponde a una registrazione V6 Sign attiva (risposta solo vero/falso
 * col nome canonico). Con debounce: mentre si scrive, non a ogni tasto. */
function AiutoAzienda({ token, azienda }: { token: string; azienda: string }) {
  const [esito, setEsito] = useState<{ match: boolean; azienda?: string } | null>(null);
  useEffect(() => {
    const v = azienda.trim();
    if (v.length < 2) {
      setEsito(null);
      return;
    }
    let vivo = true;
    const t = setTimeout(() => {
      verificaAziendaFirma(token, v)
        .then((r) => {
          if (vivo) setEsito(r.ok ? { match: !!r.match, azienda: r.azienda } : null);
        })
        .catch(() => null);
    }, 500);
    return () => {
      vivo = false;
      clearTimeout(t);
    };
  }, [token, azienda]);
  if (!esito) return null;
  return esito.match ? (
    <p className="mt-1 text-[11px] text-green-700">✓ Corrisponde a {esito.azienda} su V6 Sign</p>
  ) : (
    <p className="mt-1 text-[11px] text-amber-700">
      ⚠ Nessuna azienda V6 Sign attiva con questa grafia: controlla com&apos;è scritta nella registrazione.
    </p>
  );
}

function RigaOrganizzazione({ voce, mioUtente, ruoloRichiedente, token, onAssegnato }: RigaOrganizzazioneProps) {
  const [ruolo, setRuolo] = useState<Ruolo>(voce.ruolo);
  const [reparto, setReparto] = useState(voce.reparto || '');
  const [azienda, setAzienda] = useState(voce.azienda || '');
  const [salvando, setSalvando] = useState(false);
  const [esito, setEsito] = useState<{ ok: boolean; testo: string } | null>(null);

  const stessoUtente = voce.utente === mioUtente;
  const opzioni = stessoUtente ? [] : ruoliAssegnabili(ruoloRichiedente);
  const repartoRichiesto = ['admin', 'chief', 'esterno'].includes(ruolo);
  const invariato = ruolo === voce.ruolo && reparto === (voce.reparto || '') && azienda === (voce.azienda || '');

  async function salva() {
    if (salvando) return;
    setSalvando(true);
    setEsito(null);
    const res = await assegnaRuolo(token, voce.utente, ruolo, repartoRichiesto ? reparto.trim() : '', azienda.trim() || undefined);
    setSalvando(false);
    if (res.ok) {
      setEsito({ ok: true, testo: 'Ruolo aggiornato' });
      onAssegnato();
    } else {
      setEsito({ ok: false, testo: res.error || 'Assegnazione non riuscita' });
    }
  }

  return (
    <div className="rounded-xl border border-brand-border p-3.5">
      <div className="flex flex-wrap items-center gap-3">
        <div className="min-w-0 flex-1">
          <div className="truncate text-sm font-semibold text-violet-900">{displayName(voce.utente)}</div>
          <div className="truncate text-[11px] text-brand-muted">{voce.utente}</div>
          {voce.azienda && <div className="truncate text-[11px] text-brand-muted">🏢 {voce.azienda}</div>}
        </div>
        <div className="text-right text-xs text-brand-muted">
          {voce.tavoli === null || voce.tavoli === undefined ? (
            '&mdash;'
          ) : (
            <span>
              <span className="font-semibold text-violet-900">{voce.tavoli}</span>{' '}
              {voce.tavoli === 1 ? 'tavolo' : 'tavoli'} · <span className="font-semibold text-violet-900">{voce.chat}</span>{' '}
              {voce.chat === 1 ? 'chat' : 'chat'}
            </span>
          )}
        </div>
      </div>

      {opzioni.length > 0 && (
        <div className="mt-2.5 flex flex-wrap items-center gap-2">
          <select
            value={ruolo}
            onChange={(e) => setRuolo(e.target.value as Ruolo)}
            className="input-field w-auto py-1.5 text-sm"
            disabled={salvando}
            aria-label={`Ruolo di ${voce.utente}`}
          >
            {opzioni.map((r) => (
              <option key={r} value={r}>
                {etichettaRuolo(r)}
              </option>
            ))}
          </select>
          {repartoRichiesto && (
            <input
              type="text"
              value={reparto}
              onChange={(e) => setReparto(e.target.value)}
              placeholder="Reparto"
              className="input-field w-auto py-1.5 text-sm"
              maxLength={60}
              disabled={salvando}
              aria-label={`Reparto di ${voce.utente}`}
            />
          )}
          <input
            type="text"
            value={azienda}
            onChange={(e) => setAzienda(e.target.value)}
            placeholder="Azienda (potere di firma V6 Sign)"
            className="input-field w-auto py-1.5 text-sm"
            maxLength={120}
            disabled={salvando}
            aria-label={`Azienda di ${voce.utente}`}
          />
          <button
            type="button"
            onClick={() => void salva()}
            className="btn-primary px-3 py-1.5 text-xs"
            disabled={salvando || invariato || (repartoRichiesto && !reparto.trim())}
          >
            {salvando ? 'Salvo…' : 'Assegna'}
          </button>
          {stessoUtente && <span className="text-[11px] text-brand-muted">il tuo ruolo lo cambia solo un super admin</span>}
        </div>
      )}

      <AiutoAzienda token={token} azienda={azienda} />

      {esito && (
        <p className={`mt-2 text-xs ${esito.ok ? 'text-green-700' : 'text-red-700'}`}>{esito.testo}</p>
      )}
    </div>
  );
}

interface RubricaViewProps {
  contatti: Contatto[];
  presenze: Record<string, StatoPresenza | null>;
  mioUtente: string;
  onApriProfilo: (userId: string) => void;
  onApriProfiloProprio: () => void;
  onOpenSidebar: () => void;
}

/* Rubrica aziendale dentro l'app: tutti i colleghi con ruolo/reparto e lo
 * stato di attività (presenza Matrix — lo stesso meccanismo di «online» e
 * «ultimo accesso» delle app di messaggistica). Toccare un nome apre la
 * pagina di profilo del collega: da lì si decide se aprire la chat. Il
 * proprio nome apre il proprio profilo (foto e nome modificabili). */
function RubricaView({ contatti, presenze, mioUtente, onApriProfilo, onApriProfiloProprio, onOpenSidebar }: RubricaViewProps) {
  const ordinati = [...contatti].sort((a, b) => displayName(a.utente).localeCompare(displayName(b.utente)));

  return (
    <div className="flex h-full flex-col">
      <div className="flex items-center gap-3 border-b border-brand-border bg-brand-card px-4 py-3 lg:hidden">
        <button onClick={onOpenSidebar} className="btn-ghost -ml-2 p-2" title="Tavoli">
          <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="2">
            <path strokeLinecap="round" strokeLinejoin="round" d="M4 6h16M4 12h16M4 18h16" />
          </svg>
        </button>
        <span className="font-bold text-violet-900">Rubrica</span>
      </div>

      <div className="flex-1 overflow-y-auto p-6">
        <h2 className="text-xl font-bold text-violet-900">Rubrica</h2>
        <p className="mt-1 text-sm text-brand-muted">
          I colleghi dell&apos;azienda: tocca un nome per aprire il suo profilo e decidere se aprire la chat. Il pallino
          mostra chi è online adesso e quando è stato visto l&apos;ultima volta.
        </p>

        {ordinati.length === 0 ? (
          <div className="card-surface mt-8 p-8 text-center">
            <p className="text-sm text-brand-muted">
              La rubrica è vuota: il server non ha ancora utenti nel registro, oppure non è raggiungibile in questo
              momento.
            </p>
          </div>
        ) : (
          <div className="mt-5 space-y-2">
            {ordinati.map((c) => {
              const p = presenze[c.utente];
              const tu = c.utente === mioUtente;
              const pallino =
                p?.presenza === 'online' ? 'bg-green-500' : p?.presenza === 'unavailable' ? 'bg-amber-400' : 'bg-gray-300';
              const testo =
                p?.presenza === 'online'
                  ? 'Online'
                  : p && p.ultimoAccessoAgo > 0
                    ? `Ultimo accesso ${formattaUltimoAccesso(p.ultimoAccessoAgo)}`
                    : '—';
              return (
                <button
                  key={c.utente}
                  onClick={() => (tu ? onApriProfiloProprio() : onApriProfilo(c.utente))}
                  className="card-surface flex w-full items-center gap-3 p-3.5 text-left transition hover:shadow-hover"
                >
                  <div className="relative shrink-0">
                    <Avatar userId={c.utente} />
                    <span
                      className={`absolute -bottom-0.5 -right-0.5 h-3.5 w-3.5 rounded-full border-2 border-white ${pallino}`}
                    />
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <span className="truncate font-semibold text-violet-900">{displayName(c.utente)}</span>
                      {tu && (
                        <span className="shrink-0 rounded-full bg-violet-900/10 px-2 py-0.5 text-[10px] font-semibold text-violet-900">
                          Tu
                        </span>
                      )}
                      <span
                        className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                          c.ruolo === 'admin' || c.ruolo === 'superadmin'
                            ? 'bg-violet-900/10 text-violet-900'
                            : c.ruolo === 'chief'
                              ? 'bg-violet-600/10 text-violet-600'
                              : c.ruolo === 'esterno'
                                ? 'bg-violet-700/10 text-violet-700'
                                : 'bg-gray-100 text-gray-600'
                        }`}
                      >
                        {etichettaRuolo(c.ruolo)}
                      </span>
                    </div>
                    <div className="text-xs text-brand-muted">
                      {[c.reparto, testo].filter(Boolean).join(' · ')}
                    </div>
                  </div>
                  {!tu ? (
                    <svg viewBox="0 0 24 24" className="h-5 w-5 shrink-0 text-brand-muted" fill="none" stroke="currentColor" strokeWidth="2">
                      <path strokeLinecap="round" strokeLinejoin="round" d="M8 12h.01M12 12h.01M16 12h.01M21 12c0 4.418-4.03 8-9 8a9.86 9.86 0 01-4.255-.949L3 20l1.395-3.72C3.512 15.042 3 13.574 3 12c0-4.418 4.03-8 9-8s9 3.582 9 8z" />
                    </svg>
                  ) : (
                    <svg viewBox="0 0 24 24" className="h-5 w-5 shrink-0 text-brand-muted" fill="none" stroke="currentColor" strokeWidth="2">
                      <path strokeLinecap="round" strokeLinejoin="round" d="M16 7a4 4 0 11-8 0 4 4 0 018 0zM12 14a7 7 0 00-7 7h14a7 7 0 00-7-7z" />
                    </svg>
                  )}
                </button>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}

interface ProfiloUtenteViewProps {
  contatto: Contatto;
  presenza: StatoPresenza | null;
  onApriChat: (userId: string) => void;
  onIndietro: () => void;
  onOpenSidebar: () => void;
}

/* Pagina di profilo di un collega della rubrica: chi è, che ruolo ha, se è
 * online — e la scelta se aprire la chat (che si apre nella pagina dei
 * messaggi, a pagina intera). Niente azioni a sorpresa: si arriva qui
 * toccando un nome in rubrica. */
function ProfiloUtenteView({ contatto, presenza, onApriChat, onIndietro, onOpenSidebar }: ProfiloUtenteViewProps) {
  const pallino =
    presenza?.presenza === 'online' ? 'bg-green-500' : presenza?.presenza === 'unavailable' ? 'bg-amber-400' : 'bg-gray-300';
  const testoPresenza =
    presenza?.presenza === 'online'
      ? 'Online adesso'
      : presenza && presenza.ultimoAccessoAgo > 0
        ? `Ultimo accesso ${formattaUltimoAccesso(presenza.ultimoAccessoAgo)}`
        : 'Non disponibile';
  return (
    <div className="flex h-full flex-col">
      <div className="flex items-center gap-3 border-b border-brand-border bg-brand-card px-4 py-3">
        <button onClick={onOpenSidebar} className="btn-ghost -ml-2 p-2 lg:hidden" title="Menu">
          <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="2">
            <path strokeLinecap="round" strokeLinejoin="round" d="M4 6h16M4 12h16M4 18h16" />
          </svg>
        </button>
        <button onClick={onIndietro} className="btn-ghost -ml-1 p-2" title="Torna alla rubrica">
          <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="2">
            <path strokeLinecap="round" strokeLinejoin="round" d="M15 19l-7-7 7-7" />
          </svg>
        </button>
        <span className="font-bold text-violet-900">Profilo</span>
      </div>

      <div className="flex-1 overflow-y-auto p-6">
        <div className="card-surface mx-auto max-w-md p-8 text-center">
          <div className="mx-auto w-fit">
            <div
              className="flex h-24 w-24 items-center justify-center rounded-full text-2xl font-bold text-white"
              style={{ backgroundColor: avatarColor(contatto.utente) }}
            >
              {initials(contatto.utente)}
            </div>
          </div>
          <h2 className="mt-4 text-xl font-bold text-violet-900">{displayName(contatto.utente)}</h2>
          <div className="mt-2 flex flex-wrap items-center justify-center gap-2">
            <span
              className={`rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${
                contatto.ruolo === 'admin' || contatto.ruolo === 'superadmin'
                  ? 'bg-violet-900/10 text-violet-900'
                  : contatto.ruolo === 'chief'
                    ? 'bg-violet-600/10 text-violet-600'
                    : contatto.ruolo === 'esterno'
                      ? 'bg-violet-700/10 text-violet-700'
                      : 'bg-gray-100 text-gray-600'
              }`}
            >
              {etichettaRuolo(contatto.ruolo)}
            </span>
            {contatto.reparto && (
              <span className="rounded-full bg-gray-100 px-2.5 py-0.5 text-[11px] font-semibold text-gray-600">
                {contatto.reparto}
              </span>
            )}
          </div>
          <div className="mt-4 flex items-center justify-center gap-2 text-sm text-brand-muted">
            <span className={`h-2.5 w-2.5 rounded-full ${pallino}`} aria-hidden />
            {testoPresenza}
          </div>

          <button
            onClick={() => onApriChat(contatto.utente)}
            className="btn-primary mt-6 flex w-full items-center justify-center gap-2"
          >
            <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="2">
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                d="M8 12h.01M12 12h.01M16 12h.01M21 12c0 4.418-4.03 8-9 8a9.86 9.86 0 01-4.255-.949L3 20l1.395-3.72C3.512 15.042 3 13.574 3 12c0-4.418 4.03-8 9-8s9 3.582 9 8z"
              />
            </svg>
            Invia un messaggio
          </button>
          <p className="mt-3 text-xs text-brand-muted">
            La chat si apre nella pagina dei messaggi: se esiste già una conversazione con {displayName(contatto.utente)},
            la riapriamo invece di crearne una doppia.
          </p>
        </div>
      </div>
    </div>
  );
}

/* Calendario V6 in-app: le call programmate che riguardano l'utente, con il
 * loro ID di registro. Ogni call apre la chat e può essere aggiunta anche al
 * calendario personale (link Google): il doppio calendario. */
/* Risultati (KPI aziendali, solo amministrazione): chiude piu' chi partecipa
 * a chat in cui e' stato pubblicato un debrief. Il server classifica, qui si
 * mostra: podio, totale azienda e tabella con messaggi e tavoli creati. */
function KpiView({ token, onOpenSidebar }: { token: string; onOpenSidebar: () => void }) {
  const [kpi, setKpi] = useState<KpiAzienda | null>(null);
  const [errore, setErrore] = useState<string | null>(null);

  useEffect(() => {
    let cancellato = false;
    const carica = async () => {
      const res = await leggiKpi(token);
      if (cancellato) return;
      if (res.ok && res.kpi) {
        setKpi(res.kpi);
        setErrore(null);
      } else if (!kpi) {
        setErrore(res.error || 'Risultati non disponibili');
      }
    };
    void carica();
    const interval = window.setInterval(() => void carica(), 120000);
    return () => {
      cancellato = true;
      window.clearInterval(interval);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token]);

  const attivi = (kpi?.utenti || []).filter((p) => p.messaggi > 0 || p.debriefChiusi > 0 || p.tavoliCreati > 0);
  const podio = attivi.slice(0, 3);
  const resto = attivi.slice(3);
  const medaglie = ['\ud83e\udd47', '\ud83e\udd48', '\ud83e\udd49'];

  return (
    <div className="flex-1 overflow-y-auto p-6">
      <button onClick={onOpenSidebar} className="btn-ghost -ml-2 mb-2 p-2 lg:hidden">
        <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="2">
          <path strokeLinecap="round" strokeLinejoin="round" d="M4 6h16M4 12h16M4 18h16" />
        </svg>
      </button>
      <h2 className="text-xl font-bold text-violet-900">Risultati</h2>
      <p className="mt-1 text-sm text-brand-muted">
        I KPI aziendali delle chat: chi porta le attivita&apos; alla conclusione (un debrief pubblicato), chi scrive
        di piu&apos;, chi apre i tavoli. Aggiornati ogni pochi minuti.
      </p>

      {kpi && (
        <div className="mt-4 grid grid-cols-3 gap-2 sm:grid-cols-5">
          <div className="card-surface p-3 text-center">
            <div className="text-lg font-bold text-violet-900">{kpi.totali.debrief}</div>
            <div className="text-[11px] uppercase tracking-wide text-brand-muted">Attivita&apos; chiuse</div>
          </div>
          <div className="card-surface p-3 text-center">
            <div className="text-lg font-bold text-violet-900">{kpi.totali.chat}</div>
            <div className="text-[11px] uppercase tracking-wide text-brand-muted">Chat di lavoro</div>
          </div>
          <div className="card-surface p-3 text-center">
            <div className="text-lg font-bold text-violet-900">{kpi.totali.messaggi}</div>
            <div className="text-[11px] uppercase tracking-wide text-brand-muted">Messaggi</div>
          </div>
          {/* Lotto B: esiti della fase trattativa (quando il server li manda). */}
          <div className="card-surface p-3 text-center">
            <div className="text-lg font-bold text-green-700">{kpi.totali.vinte ?? '—'}</div>
            <div className="text-[11px] uppercase tracking-wide text-brand-muted">Trattative vinte</div>
          </div>
          <div className="card-surface p-3 text-center">
            <div className="text-lg font-bold text-red-700">{kpi.totali.perse ?? '—'}</div>
            <div className="text-[11px] uppercase tracking-wide text-brand-muted">Trattative perse</div>
          </div>
        </div>
      )}

      {errore && (
        <div className="mt-4 rounded-lg border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-xs leading-snug text-amber-800">
          {errore} — il bot V6 deve essere configurato sul servizio API e va usato dall&apos;amministrazione.
        </div>
      )}

      {!kpi && !errore && <div className="mt-6 text-sm text-brand-muted">Calcolo i risultati…</div>}

      {kpi && podio.length === 0 && (
        <div className="card-surface mt-4 p-6 text-center text-sm text-brand-muted">
          Ancora nessun risultato: appena si chiude la prima attivita&apos; con il debrief, la classifica parte.
        </div>
      )}

      {podio.length > 0 && (
        <div className="mt-5 grid grid-cols-1 gap-2 sm:grid-cols-3">
          {podio.map((p, i) => (
            <div key={p.utente} className="card-surface p-4">
              <div className="flex items-center gap-2">
                <span className="text-xl">{medaglie[i]}</span>
                <div className="min-w-0">
                  <div className="truncate font-semibold text-violet-900">{displayName(p.utente)}</div>
                  <div className="truncate text-[11px] text-brand-muted">
                    {etichettaRuolo(p.ruolo as Ruolo)}
                    {p.reparto ? ` · ${p.reparto}` : ''}
                  </div>
                </div>
              </div>
              <div className="mt-2 text-sm text-brand-text">
                <span className="font-bold text-violet-900">{p.debriefChiusi}</span> attivita&apos; chiuse ·{' '}
                <span className="font-semibold">{p.messaggi}</span> messaggi
              </div>
              {(p.vinte ?? 0) > 0 && (
                <div className="mt-1 text-xs font-semibold text-green-700">
                  🏆 {p.vinte} trattativ{p.vinte === 1 ? 'a vinta' : 'e vinte'}
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      {resto.length > 0 && (
        <div className="mt-4 space-y-2">
          {resto.map((p, i) => (
            <RigaKpi key={p.utente} p={p} posizione={i + 4} />
          ))}
        </div>
      )}
    </div>
  );
}

function RigaKpi({ p, posizione }: { p: KpiPersona; posizione: number }) {
  return (
    <div className="card-surface flex items-center gap-3 p-3">
      <span className="w-6 shrink-0 text-center text-sm font-semibold text-brand-muted">{posizione}</span>
      <div className="min-w-0 flex-1">
        <div className="truncate font-medium text-violet-900">{displayName(p.utente)}</div>
        <div className="truncate text-[11px] text-brand-muted">
          {etichettaRuolo(p.ruolo as Ruolo)}
          {p.reparto ? ` · ${p.reparto}` : ''}
        </div>
      </div>
      <div className="shrink-0 text-right text-xs text-brand-text">
        <div>
          <span className="font-bold text-violet-900">{p.debriefChiusi}</span> chiuse
          {(p.vinte ?? 0) > 0 && <span className="ml-1 font-semibold text-green-700">· 🏆 {p.vinte}</span>}
        </div>
        <div className="text-brand-muted">
          {p.messaggi} msg · {p.tavoliCreati} tavoli
        </div>
      </div>
    </div>
  );
}

function CalendarioView({
  token,
  onApriChat,
  onOpenSidebar,
}: {
  token: string;
  onApriChat: (roomId: string) => void;
  onOpenSidebar: () => void;
}) {
  const [call, setCall] = useState<CallV6[] | null>(null);
  const [errore, setErrore] = useState<string | null>(null);

  useEffect(() => {
    let cancellato = false;
    const carica = async () => {
      const res = await listaCallV6(token);
      if (cancellato) return;
      if (res.ok && res.call) {
        setCall(res.call);
        setErrore(null);
      } else if (!call) {
        setErrore(res.error || 'Calendario non disponibile');
      }
    };
    void carica();
    const interval = window.setInterval(() => void carica(), 120000);
    return () => {
      cancellato = true;
      window.clearInterval(interval);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token]);

  const adesso = Date.now();
  const prossime = (call || []).filter((c) => c.fine >= adesso);
  const passate = (call || []).filter((c) => c.fine < adesso).reverse();
  const fmtData = (ms: number) => {
    const d = new Date(ms);
    const oggi = new Date();
    const domani = new Date(Date.now() + 24 * 60 * 60 * 1000);
    const stessoGiorno = (a: Date, b: Date) => a.toDateString() === b.toDateString();
    const ora = d.toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit' });
    if (stessoGiorno(d, oggi)) return `Oggi alle ${ora}`;
    if (stessoGiorno(d, domani)) return `Domani alle ${ora}`;
    return d.toLocaleString('it-IT', { weekday: 'short', day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });
  };

  function card(c: CallV6, passata: boolean) {
    return (
      <div
        key={c.callId}
        className={`card-surface p-4 ${passata ? 'opacity-70' : ''}`}
      >
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0">
            <div className="truncate font-semibold text-violet-900">{c.titolo}</div>
            <div className="text-xs text-brand-muted">
              {fmtData(c.inizio)} → {new Date(c.fine).toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit' })}
              {c.da ? ` · creata da ${displayName(c.da)}` : ''}
            </div>
            {c.partecipanti.length > 0 && (
              <div className="mt-1 text-[11px] text-brand-muted">{c.partecipanti.map(displayName).join(', ')}</div>
            )}
            {c.note && <div className="mt-1 text-xs text-brand-text">{c.note}</div>}
          </div>
          <div className="flex shrink-0 flex-col items-end gap-1.5">
            {!passata && (
              <a
                href={linkCalendario({ titolo: c.titolo, inizio: c.inizio, fine: c.fine, note: c.note })}
                target="_blank"
                rel="noopener noreferrer"
                className="btn-ghost px-2.5 py-1.5 text-xs"
              >
                📅 Mio calendario
              </a>
            )}
            <button onClick={() => onApriChat(c.roomId)} className="btn-primary px-2.5 py-1.5 text-xs">
              Apri chat
            </button>
          </div>
        </div>
        <div className="mt-2 text-[10px] uppercase tracking-wide text-brand-muted">ID {c.callId}</div>
      </div>
    );
  }

  return (
    <div className="flex-1 overflow-y-auto p-6">
      <button onClick={onOpenSidebar} className="btn-ghost -ml-2 mb-2 p-2 lg:hidden">
        <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="2">
          <path strokeLinecap="round" strokeLinejoin="round" d="M4 6h16M4 12h16M4 18h16" />
        </svg>
      </button>
      <h2 className="text-xl font-bold text-violet-900">Calendario V6</h2>
      <p className="mt-1 text-sm text-brand-muted">
        Le call programmate dei tuoi tavoli, con il loro ID: si tengono d&apos;occhio qui e, con un tap, finiscono anche
        nel tuo calendario personale con Meet.
      </p>

      {errore && (
        <div className="mt-4 rounded-lg border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-xs leading-snug text-amber-800">
          {errore} — serve il bot V6 configurato sul servizio API.
        </div>
      )}

      {!call && !errore && <div className="mt-6 text-sm text-brand-muted">Carico il calendario…</div>}

      {call && (
        <>
          <h3 className="mt-5 text-xs font-semibold uppercase tracking-wider text-brand-muted">Prossime</h3>
          {prossime.length === 0 ? (
            <div className="card-surface mt-2 p-6 text-center text-sm text-brand-muted">
              Nessuna call programmata: si programmano dal pulsante 📅 dentro una chat.
            </div>
          ) : (
            <div className="mt-2 space-y-2">{prossime.map((c) => card(c, false))}</div>
          )}
          {passate.length > 0 && (
            <>
              <h3 className="mt-6 text-xs font-semibold uppercase tracking-wider text-brand-muted">Passate</h3>
              <div className="mt-2 space-y-2">{passate.map((c) => card(c, true))}</div>
            </>
          )}
        </>
      )}
    </div>
  );
}

/* Registro modifiche (audit log): i cambi di ruolo (e, per il superadmin,
 * le config AI) letti dal registro su Synapse. Sezione richiudibile. */
function SezioneAudit({ chi, token }: { chi: ChiSono | null; token: string }) {
  const [aperto, setAperto] = useState(false);
  const [voci, setVoci] = useState<VoceAudit[] | null>(null);
  const [errore, setErrore] = useState<string | null>(null);

  useEffect(() => {
    if (!aperto || voci || !chi?.puoGestireRuoli) return;
    let vivo = true;
    leggiAudit(token).then((res) => {
      if (!vivo) return;
      if (res.ok) setVoci(res.voci || []);
      else setErrore(res.error || 'Registro non disponibile');
    });
    return () => {
      vivo = false;
    };
  }, [aperto, voci, chi?.puoGestireRuoli, token]);

  if (!chi?.puoGestireRuoli) return null;
  return (
    <div className="mt-4 rounded-xl border border-brand-border">
      <button
        type="button"
        onClick={() => setAperto((p) => !p)}
        className="flex w-full items-center justify-between px-4 py-3 text-left"
      >
        <span className="text-sm font-semibold text-violet-900">Registro modifiche</span>
        <span className="text-xs text-brand-muted">{aperto ? 'Chiudi ▲' : 'Apri ▼'}</span>
      </button>
      {aperto && (
        <div className="border-t border-brand-border px-4 py-3">
          {errore && <p className="text-xs text-red-700">{errore}</p>}
          {!errore && !voci && <p className="text-xs text-brand-muted">Carico lo storico…</p>}
          {voci && voci.length === 0 && <p className="text-xs text-brand-muted">Nessuna modifica registrata, per ora.</p>}
          {voci && voci.length > 0 && (
            <ul className="space-y-1.5">
              {voci.slice(0, 30).map((v, i) => (
                <li key={i} className="text-xs leading-snug text-brand-text">
                  <span className="font-semibold text-violet-900">{displayName(v.da || v.utente)}</span>{' '}
                  {/* Lotto S3: anche export, nuovi dispositivi e scadenze esterni. */}
                  {v.tipo === 'ruolo'
                    ? 'ha assegnato'
                    : v.tipo === 'export'
                      ? 'ha esportato'
                      : v.tipo === 'dispositivo'
                        ? 'nuovo dispositivo per'
                        : v.tipo === 'scadenza'
                          ? 'account esterno scaduto e disattivato:'
                          : 'ha configurato'}{' '}
                  <span className="font-medium">{v.dettaglio}</span>
                  {v.tipo === 'ruolo' && <> a <span className="font-medium">{displayName(v.utente)}</span></>}
                  {v.ts > 0 && <span className="text-brand-muted"> · {new Date(v.ts).toLocaleString('it-IT')}</span>}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}

/* Configurazione AI per reparto (solo superadmin): provider Groq o Mistral per
 * ogni reparto, chiave facoltativa (vuota = usa quella del server), modello.
 * Le config vivono nel registro su Synapse, come i ruoli. */
function AiRepartiPanel({ chi, token, onSalvato }: { chi: ChiSono | null; token: string; onSalvato: () => void }) {
  const reparti = Array.from(new Set((chi?.contatti || []).map((c) => c.reparto).filter(Boolean))) as string[];
  const [reparto, setReparto] = useState('');
  const [provider, setProvider] = useState<'' | ProviderAi>('');
  const [chiave, setChiave] = useState('');
  const [model, setModel] = useState('');
  const [salvando, setSalvando] = useState(false);
  const [esito, setEsito] = useState<{ ok: boolean; testo: string } | null>(null);

  async function salva() {
    setSalvando(true);
    setEsito(null);
    const res = await salvaAiReparto(token, { reparto: reparto.trim(), provider, key: chiave.trim(), model: model.trim() });
    setSalvando(false);
    if (res.ok) {
      setEsito({ ok: true, testo: 'Configurazione salvata nel registro' });
      setChiave('');
      onSalvato();
    } else {
      setEsito({ ok: false, testo: res.error || 'Salvataggio non riuscito' });
    }
  }

  return (
    <div className="mt-5 rounded-xl border border-brand-border p-4">
      <h3 className="text-sm font-bold text-violet-900">Assistente AI per reparto</h3>
      <p className="mt-1 text-xs leading-snug text-brand-muted">
        Il debrief di ogni reparto può usare un motore diverso: <strong>Groq</strong> (llama, veloce) o{' '}
        <strong>Mistral</strong>. Senza chiave si usa quella già configurata sul server
        {chi?.aiBase ? ` (ora: ${chi.aiBase})` : ' (ora: nessuna)'}. Senza reparto vale per tutti.
      </p>
      {(chi?.ai || []).length > 0 && (
        <div className="mt-2.5 flex flex-wrap gap-1.5">
          {chi!.ai!.map((a) => (
            <span
              key={a.reparto || 'default'}
              className="rounded-full bg-violet-900/5 px-2.5 py-1 text-[11px] font-medium text-violet-900"
            >
              {a.reparto || 'default'}: {a.provider}
              {a.model ? ` (${a.model})` : ''}
              {a.conChiave ? ' · chiave propria' : ''}
            </span>
          ))}
        </div>
      )}
      <div className="mt-3 grid gap-2 sm:grid-cols-3">
        <div>
          <label className="block text-[11px] font-semibold uppercase tracking-wide text-brand-muted">Reparto</label>
          <input
            className="input-field mt-1"
            value={reparto}
            onChange={(e) => setReparto(e.target.value)}
            list="v6-reparti"
            placeholder="(tutti) o nome reparto"
          />
          <datalist id="v6-reparti">
            {reparti.map((r) => (
              <option key={r} value={r} />
            ))}
          </datalist>
        </div>
        <div>
          <label className="block text-[11px] font-semibold uppercase tracking-wide text-brand-muted">Motore</label>
          <select
            className="input-field mt-1"
            value={provider}
            onChange={(e) => setProvider(e.target.value as '' | ProviderAi)}
          >
            <option value="">Rimuovi (usa default)</option>
            <option value="groq">Groq</option>
            <option value="mistral">Mistral</option>
          </select>
        </div>
        <div>
          <label className="block text-[11px] font-semibold uppercase tracking-wide text-brand-muted">Chiave (facoltativa)</label>
          <input
            type="password"
            className="input-field mt-1"
            value={chiave}
            onChange={(e) => setChiave(e.target.value)}
            placeholder="se vuota usa quella del server"
          />
        </div>
      </div>
      <div className="mt-2 grid gap-2 sm:grid-cols-3">
        <div className="sm:col-span-2">
          <label className="block text-[11px] font-semibold uppercase tracking-wide text-brand-muted">Modello (facoltativo)</label>
          <input
            className="input-field mt-1"
            value={model}
            onChange={(e) => setModel(e.target.value)}
            placeholder={provider === 'mistral' ? 'mistral-small-latest' : 'llama-3.3-70b-versatile'}
          />
        </div>
        <div className="flex items-end">
          <button type="button" onClick={() => void salva()} disabled={salvando} className="btn-primary w-full">
            {salvando ? 'Salvo…' : 'Salva'}
          </button>
        </div>
      </div>
      {esito && (
        <p className={`mt-2 text-xs ${esito.ok ? 'text-green-700' : 'text-violet-700'}`}>{esito.testo}</p>
      )}
    </div>
  );
}

/* Debrief scritto a mano quando il server non ha l'AI configurata: stesso
 * messaggio it.v6.debrief, così resta nel documento della chat. In alternativa
 * si può scaricare il PDF compilabile (AcroForm) e tenerlo con la pratica. */
function DebriefDialog({
  token,
  roomId,
  versione,
  onChiudi,
  onPubblica,
}: {
  token: string;
  roomId: string;
  versione: number;
  onChiudi: () => void;
  onPubblica: (testo: string) => void;
}) {
  const [testo, setTesto] = useState('');
  const [scaricando, setScaricando] = useState(false);

  async function scaricaPdf() {
    setScaricando(true);
    const res = await scaricaDebriefPdf(token, roomId);
    setScaricando(false);
    if (!res.ok) alert(res.error || 'Download non riuscito: riprova tra poco.');
  }

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 p-0 sm:items-center sm:p-6" onClick={onChiudi}>
      <div
        className="card-surface w-full max-w-lg rounded-b-none p-6 sm:rounded-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <h2 className="text-lg font-bold text-violet-900">Debrief della chat</h2>
        <p className="mt-1 text-sm text-brand-muted">
          Il server non ha l&apos;assistente configurato: scrivi tu il debrief (versione {versione}). Una struttura
          utile: contesto, decisioni, azioni con i nomi, punti ancora aperti.
        </p>
        <textarea
          className="input-field mt-3 min-h-40 resize-y"
          value={testo}
          onChange={(e) => setTesto(e.target.value)}
          placeholder={'Contesto:\nDecisioni:\nAzioni:\nAperti:'}
          autoFocus
        />
        <div className="mt-3 flex gap-2">
          <button type="button" onClick={onChiudi} className="btn-ghost flex-1">
            Annulla
          </button>
          <button type="button" onClick={() => onPubblica(testo.trim())} className="btn-primary flex-1" disabled={!testo.trim()}>
            Pubblica
          </button>
        </div>
        <button
          type="button"
          onClick={() => void scaricaPdf()}
          disabled={scaricando}
          className="btn-ghost mt-3 w-full text-xs"
        >
          {scaricando ? 'Preparo il PDF…' : '📄 Scarica PDF compilabile'}
        </button>
      </div>
    </div>
  );
}

/* Correzione del debrief guidato: al mount legge le risposte (azione 'leggi')
 * e le mette in 5 caselle di testo; al salvataggio ripubblica il debrief
 * come versione aggiornata (azione 'modifica'). */
function ModificaDebriefDialog({
  token,
  roomId,
  onChiudi,
}: {
  token: string;
  roomId: string;
  onChiudi: () => void;
}) {
  const [domande, setDomande] = useState<Array<{ id: string; emoji: string; domanda: string }>>([]);
  const [valori, setValori] = useState<Record<string, string>>({});
  const [caricando, setCaricando] = useState(true);
  const [salvando, setSalvando] = useState(false);
  const [esito, setEsito] = useState<string | null>(null);
  const [errore, setErrore] = useState<string | null>(null);

  useEffect(() => {
    let vivo = true;
    (async () => {
      const res = await debriefGuidatoV6(token, roomId, 'leggi');
      if (!vivo) return;
      if (!res.ok) {
        setErrore(res.error || 'Lettura del debrief non riuscita');
        setCaricando(false);
        return;
      }
      const dom = res.domande || [];
      const mappa: Record<string, string> = {};
      for (const r of res.risposte || []) mappa[r.id] = r.testo;
      setDomande(dom);
      setValori(mappa);
      setCaricando(false);
    })();
    return () => {
      vivo = false;
    };
  }, [token, roomId]);

  async function salva() {
    setSalvando(true);
    setErrore(null);
    const risposte = domande.map((d) => ({ id: d.id, testo: (valori[d.id] || '').trim() }));
    const res = await debriefGuidatoV6(token, roomId, 'modifica', { risposte });
    setSalvando(false);
    if (!res.ok) {
      setErrore(res.error || 'Salvataggio non riuscito');
      return;
    }
    setEsito(`Debrief ripubblicato: versione ${res.versione || '-'}${res.aggiornamento ? ' (aggiornamento)' : ''}.`);
  }

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 p-0 sm:items-center sm:p-6" onClick={onChiudi}>
      <div
        className="card-surface scrollbar-thin max-h-[85vh] w-full max-w-lg overflow-y-auto rounded-b-none p-6 sm:rounded-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <h2 className="text-lg font-bold text-violet-900">✏️ Correggi il debrief</h2>
        <p className="mt-1 text-sm text-brand-muted">
          Sistemare qualcosa dopo la stesura: modifica i testi e salva. Il debrief viene ripubblicato come
          nuova versione, il documento e l&apos;email usano sempre l&apos;ultima.
        </p>
        {caricando && <p className="mt-4 text-sm text-brand-muted">Leggo il debrief…</p>}
        {!caricando &&
          domande.map((d) => (
            <div key={d.id} className="mt-3">
              <label className="mb-1 block text-xs font-semibold text-violet-900">
                {d.emoji} {d.domanda}
              </label>
              <textarea
                className="input-field min-h-20 resize-y"
                value={valori[d.id] || ''}
                onChange={(e) => setValori((prev) => ({ ...prev, [d.id]: e.target.value }))}
              />
            </div>
          ))}
        {esito && <p className="mt-3 rounded-lg bg-emerald-50 px-3 py-2 text-sm text-emerald-700">✅ {esito}</p>}
        {errore && <p className="mt-3 rounded-lg bg-rose-50 px-3 py-2 text-sm text-rose-700">{errore}</p>}
        <div className="mt-4 flex gap-2">
          <button type="button" onClick={onChiudi} className="btn-ghost flex-1">
            Chiudi
          </button>
          <button
            type="button"
            onClick={() => void salva()}
            className="btn-primary flex-1"
            disabled={caricando || salvando || domande.length === 0}
          >
            {salvando ? 'Salvo…' : 'Salva nuova versione'}
          </button>
        </div>
      </div>
    </div>
  );
}

/* Email di riepilogo del debrief: al mount chiede l'anteprima all'API
 * (testo, oggetto, agenti contattabili con la loro email dal registro);
 * l'utente sceglie gli agenti in copia, aggiunge indirizzi esterni e se
 * allegare anche il PDF, poi invia. */
function EmailDebriefDialog({
  token,
  roomId,
  onChiudi,
}: {
  token: string;
  roomId: string;
  onChiudi: () => void;
}) {
  const [caricando, setCaricando] = useState(true);
  const [oggetto, setOggetto] = useState('');
  const [testo, setTesto] = useState('');
  const [agenti, setAgenti] = useState<Array<{ utente: string; nome: string; email: string; ruolo: string }>>([]);
  const [scelti, setScelti] = useState<string[]>([]);
  const [esterni, setEsterni] = useState('');
  const [allega, setAllega] = useState(true);
  const [invio, setInvio] = useState(false);
  const [esito, setEsito] = useState<string | null>(null);
  const [errore, setErrore] = useState<string | null>(null);

  useEffect(() => {
    let vivo = true;
    (async () => {
      const res = await debriefEmailV6(token, roomId, 'anteprima');
      if (!vivo) return;
      if (!res.ok) {
        setErrore(res.error || 'Anteprima non disponibile');
        setCaricando(false);
        return;
      }
      setOggetto(res.oggetto || 'Debrief V6 Chat');
      setTesto(res.testo || '');
      setAgenti(res.agenti || []);
      /* Di default tutti gli agenti con email sono in copia. */
      setScelti((res.agenti || []).map((a) => a.email));
      setCaricando(false);
    })();
    return () => {
      vivo = false;
    };
  }, [token, roomId]);

  function toggleEmail(email: string) {
    setScelti((prev) => (prev.includes(email) ? prev.filter((x) => x !== email) : [...prev, email]));
  }

  async function invia() {
    setInvio(true);
    setErrore(null);
    const res = await debriefEmailV6(token, roomId, 'invia', {
      ccAgenti: scelti,
      ccEsterni: esterni
        .split(/[\n,;]+/)
        .map((s) => s.trim())
        .filter(Boolean),
      allega,
    });
    setInvio(false);
    if (!res.ok) {
      setErrore(res.error || 'Invio non riuscito');
      return;
    }
    const senza = res.senzaEmail && res.senzaEmail.length > 0 ? ` (senza email: ${res.senzaEmail.join(', ')})` : '';
    setEsito(`✉️ Email inviata a ${(res.destinatari || []).join(', ')}${senza}`);
  }

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 p-0 sm:items-center sm:p-6" onClick={onChiudi}>
      <div
        className="card-surface scrollbar-thin max-h-[85vh] w-full max-w-lg overflow-y-auto rounded-b-none p-6 sm:rounded-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <h2 className="text-lg font-bold text-violet-900">✉️ Email di riepilogo</h2>
        <p className="mt-1 text-sm text-brand-muted">
          Il bot ha preparato il messaggio: controllalo, scegli chi mettere in copia e invia.
        </p>
        {caricando && <p className="mt-4 text-sm text-brand-muted">Preparo l&apos;anteprima…</p>}
        {!caricando && (
          <>
            <label className="mt-3 mb-1 block text-xs font-semibold text-violet-900">Oggetto</label>
            <input className="input-field" value={oggetto} onChange={(e) => setOggetto(e.target.value)} readOnly />
            <label className="mt-3 mb-1 block text-xs font-semibold text-violet-900">Messaggio</label>
            <pre className="scrollbar-thin input-field max-h-48 overflow-auto whitespace-pre-wrap text-xs leading-relaxed">{testo}</pre>
            {agenti.length > 0 && (
              <>
                <p className="mt-3 mb-1 text-xs font-semibold text-violet-900">Agenti in copia (CC)</p>
                <div className="space-y-1">
                  {agenti.map((a) => (
                    <label key={a.email} className="flex items-center gap-2 text-sm text-brand-text">
                      <input
                        type="checkbox"
                        checked={scelti.includes(a.email)}
                        onChange={() => toggleEmail(a.email)}
                        className="accent-violet-600"
                      />
                      <span className="min-w-0 truncate">
                        {a.nome} <span className="text-brand-muted">({a.email})</span>
                      </span>
                    </label>
                  ))}
                </div>
              </>
            )}
            <label className="mt-3 mb-1 block text-xs font-semibold text-violet-900">
              Altri indirizzi (uno per riga o separati da virgola)
            </label>
            <textarea
              className="input-field min-h-16 resize-y"
              value={esterni}
              onChange={(e) => setEsterni(e.target.value)}
              placeholder="esempio@azienda.it"
            />
            <label className="mt-3 flex items-center gap-2 text-sm text-brand-text">
              <input type="checkbox" checked={allega} onChange={(e) => setAllega(e.target.checked)} className="accent-violet-600" />
              📎 Allega anche il documento PDF del debrief
            </label>
          </>
        )}
        {esito && <p className="mt-3 rounded-lg bg-emerald-50 px-3 py-2 text-sm text-emerald-700">{esito}</p>}
        {errore && <p className="mt-3 rounded-lg bg-rose-50 px-3 py-2 text-sm text-rose-700">{errore}</p>}
        <div className="mt-4 flex gap-2">
          <button type="button" onClick={onChiudi} className="btn-ghost flex-1">
            Chiudi
          </button>
          <button
            type="button"
            onClick={() => void invia()}
            className="btn-primary flex-1"
            disabled={caricando || invio || !!esito}
          >
            {invio ? 'Invio…' : 'Invia email'}
          </button>
        </div>
      </div>
    </div>
  );
}

/* Programma una call Meet (non la chiama subito): titolo, domani 10:00-11:00
 * come default, partecipanti della chat e — facoltative — le email della
 * controparte per l'invito del calendario. Al salvataggio il server registra
 * la call in chat (con annuncio del bot) e si apre Google Calendar
 * precompilato con il Meet generato al salvataggio dell'evento. */
function ProgrammaCallDialog({
  chi,
  nomeChat,
  onChiudi,
  onProgramma,
}: {
  chi: ChiSono | null;
  nomeChat: string;
  onChiudi: () => void;
  onProgramma: (dati: { titolo: string; inizio: number; fine: number; partecipanti: string[]; note: string; emails: string[] }) => void;
}) {
  const domani = new Date(Date.now() + 24 * 60 * 60 * 1000);
  const isoDomani = `${domani.getFullYear()}-${String(domani.getMonth() + 1).padStart(2, '0')}-${String(domani.getDate()).padStart(2, '0')}`;
  const [titolo, setTitolo] = useState(nomeChat ? `Call: ${nomeChat}` : 'Call V6');
  const [data, setData] = useState(isoDomani);
  const [oraInizio, setOraInizio] = useState('10:00');
  const [oraFine, setOraFine] = useState('11:00');
  const [note, setNote] = useState('');
  const [emails, setEmails] = useState('');
  const [partecipanti, setPartecipanti] = useState<string[]>([]);
  const [invio, setInvio] = useState(false);
  const [errore, setErrore] = useState<string | null>(null);
  const contatti = (chi?.contatti || []).filter((c) => c.utente !== chi?.utente);

  function toggle(u: string) {
    setPartecipanti((prev) => (prev.includes(u) ? prev.filter((x) => x !== u) : [...prev, u]));
  }

  function submit() {
    const inizio = new Date(`${data}T${oraInizio}`).getTime();
    const fine = new Date(`${data}T${oraFine}`).getTime();
    if (!Number.isFinite(inizio) || !Number.isFinite(fine)) {
      setErrore('Data od ora non valide.');
      return;
    }
    if (fine <= inizio) {
      setErrore("L'orario di fine deve essere dopo l'inizio.");
      return;
    }
    setInvio(true);
    onProgramma({
      titolo,
      inizio,
      fine,
      partecipanti,
      note,
      emails: emails
        .split(/[;,\s]+/)
        .map((e) => e.trim())
        .filter(Boolean),
    });
  }

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 p-0 sm:items-center sm:p-6" onClick={onChiudi}>
      <div
        className="card-surface max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-b-none p-6 sm:rounded-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <h2 className="text-lg font-bold text-violet-900">Programma una call</h2>
        <p className="mt-1 text-sm text-brand-muted">
          Fissa l&apos;appuntamento nel calendario (con Meet generato da Google): il bot la annuncia in chat e, mezz&apos;ora dopo
          la fine, ricorda di fare il debrief.
        </p>
        <label className="mt-4 block text-xs font-semibold uppercase tracking-wide text-brand-muted">Titolo</label>
        <input className="input-field mt-1" value={titolo} onChange={(e) => setTitolo(e.target.value)} autoFocus />
        <div className="mt-3 grid grid-cols-3 gap-2">
          <div>
            <label className="block text-xs font-semibold uppercase tracking-wide text-brand-muted">Data</label>
            <input type="date" className="input-field mt-1" value={data} onChange={(e) => setData(e.target.value)} />
          </div>
          <div>
            <label className="block text-xs font-semibold uppercase tracking-wide text-brand-muted">Inizio</label>
            <input type="time" className="input-field mt-1" value={oraInizio} onChange={(e) => setOraInizio(e.target.value)} />
          </div>
          <div>
            <label className="block text-xs font-semibold uppercase tracking-wide text-brand-muted">Fine</label>
            <input type="time" className="input-field mt-1" value={oraFine} onChange={(e) => setOraFine(e.target.value)} />
          </div>
        </div>
        {contatti.length > 0 && (
          <div className="mt-3">
            <label className="block text-xs font-semibold uppercase tracking-wide text-brand-muted">Partecipanti della chat</label>
            <div className="mt-1 flex flex-wrap gap-1.5">
              {contatti.map((c) => (
                <button
                  key={c.utente}
                  type="button"
                  onClick={() => toggle(c.utente)}
                  className={`rounded-full px-2.5 py-1 text-xs font-medium transition ${
                    partecipanti.includes(c.utente)
                      ? 'bg-violet-600 text-white'
                      : 'bg-violet-900/5 text-violet-900 hover:bg-violet-900/10'
                  }`}
                >
                  {displayName(c.utente)}
                </button>
              ))}
            </div>
          </div>
        )}
        <label className="mt-3 block text-xs font-semibold uppercase tracking-wide text-brand-muted">Note (facoltative)</label>
        <textarea
          className="input-field mt-1 min-h-16 resize-y"
          value={note}
          onChange={(e) => setNote(e.target.value)}
          placeholder="Ordine del giorno, documenti da preparare…"
        />
        <label className="mt-3 block text-xs font-semibold uppercase tracking-wide text-brand-muted">
          Email cliente per l&apos;invito (facoltative)
        </label>
        <input
          className="input-field mt-1"
          value={emails}
          onChange={(e) => setEmails(e.target.value)}
          placeholder="nome@azienda.it, altra@azienda.it"
        />
        {errore && <p className="mt-2 text-sm text-violet-700">{errore}</p>}
        <div className="mt-4 flex gap-2">
          <button type="button" onClick={onChiudi} className="btn-ghost flex-1">
            Annulla
          </button>
          <button type="button" onClick={submit} className="btn-primary flex-1" disabled={!titolo.trim() || invio}>
            {invio ? 'Programmo…' : 'Programma e apri il calendario'}
          </button>
        </div>
      </div>
    </div>
  );
}

/* Chiamata WebRTC in arrivo: modal globale che funziona anche se sei in
 * un'altra chat della lista (come la schermata di WhatsApp). */
function ChiamataInArrivo({ peer, onRispondi, onRifiuta }: { peer: string; onRispondi: () => void; onRifiuta: () => void }) {
  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/60 p-6">
      <div className="card-surface w-full max-w-sm rounded-2xl p-6 text-center shadow-hover">
        <div className="relative mx-auto h-fit w-fit">
          <span className="v6-ring absolute inset-0 rounded-full bg-green-500/40" />
          <span className="v6-ring absolute inset-0 rounded-full bg-green-500/30" style={{ animationDelay: '0.8s' }} />
          <div className="relative">
            <Avatar userId={peer} />
          </div>
        </div>
        <div className="mt-3 text-lg font-bold text-violet-900">{displayName(peer)}</div>
        <div className="mt-1 animate-pulse text-sm text-brand-muted">Chiamata in arrivo…</div>
        <div className="mt-5 flex gap-3">
          <button
            type="button"
            onClick={onRifiuta}
            className="flex-1 rounded-xl bg-red-600 px-4 py-3 text-sm font-semibold text-white transition hover:bg-red-700"
          >
            Rifiuta
          </button>
          <button
            type="button"
            onClick={onRispondi}
            className="flex-1 rounded-xl bg-green-600 px-4 py-3 text-sm font-semibold text-white transition hover:bg-green-700"
          >
            Rispondi
          </button>
        </div>
      </div>
    </div>
  );
}
