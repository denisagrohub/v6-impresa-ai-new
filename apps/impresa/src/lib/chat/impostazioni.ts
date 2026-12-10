/* Impostazioni personali dell'app (Lotto F — stile WhatsApp/Telegram).
 *
 * Ogni utente sceglie il tono di notifica, la vibrazione, l'anteprima dei
 * messaggi e un eventuale silenzio notturno. Tutto vive in localStorage:
 * vale per questo dispositivo, nessun server, nessun costo, funziona anche
 * offline. I suoni sono generati con la Web Audio API (niente file audio,
 * zero KB aggiuntivi sull'app).
 */

export interface Impostazioni {
  /* Suono/vibrazione quando arriva un messaggio da altri. */
  notifiche: boolean;
  /* Id del tono (vedi TONI). */
  tono: string;
  /* Volume 0..1. */
  volume: number;
  /* navigator.vibrate, dove il telefono lo permette (Android/Chrome). */
  vibrazione: boolean;
  /* Mostra il testo del messaggio nella notifica di sistema. */
  anteprima: boolean;
  /* Silenzio notturno 'HH:MM' (vuoto = disattivo). */
  silenzioDa: string;
  silenzioA: string;
}

export const IMPOSTAZIONI_DEFAULT: Impostazioni = {
  notifiche: true,
  tono: 'v6',
  volume: 0.6,
  vibrazione: true,
  anteprima: true,
  silenzioDa: '',
  silenzioA: '',
};

const CHIAVE = 'v6chat.impostazioni';

export function leggiImpostazioni(): Impostazioni {
  if (typeof window === 'undefined') return { ...IMPOSTAZIONI_DEFAULT };
  try {
    const grezzo = window.localStorage.getItem(CHIAVE);
    if (!grezzo) return { ...IMPOSTAZIONI_DEFAULT };
    return { ...IMPOSTAZIONI_DEFAULT, ...(JSON.parse(grezzo) as Partial<Impostazioni>) };
  } catch {
    return { ...IMPOSTAZIONI_DEFAULT };
  }
}

export function salvaImpostazioni(impostazioni: Impostazioni): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(CHIAVE, JSON.stringify(impostazioni));
  } catch {
    /* storage bloccato o pieno: le impostazioni restano valide solo in pagina */
  }
}

/* Toni disponibili: generati a runtime, nessun asset da scaricare. */
export const TONI: Array<{ id: string; nome: string }> = [
  { id: 'v6', nome: 'V6 Bolla (predefinito)' },
  { id: 'classico', nome: 'Classico' },
  { id: 'campanello', nome: 'Campanello' },
  { id: 'goccia', nome: 'Goccia' },
  { id: 'pop', nome: 'Pop' },
  { id: 'silenzioso', nome: 'Silenzioso (solo vibrazione)' },
];

/* Piccole partiture: note [frequenza Hz, inizio s, durata s, forma d'onda]. */
type Nota = { f: number; t: number; d: number; tipo?: OscillatorType };

const PARTITURE: Record<string, Nota[]> = {
  v6: [
    { f: 784, t: 0, d: 0.09 },
    { f: 1047, t: 0.1, d: 0.16 },
  ],
  classico: [
    { f: 587, t: 0, d: 0.1 },
    { f: 784, t: 0.12, d: 0.18 },
  ],
  campanello: [
    { f: 1319, t: 0, d: 0.3, tipo: 'triangle' },
    { f: 1319, t: 0.18, d: 0.25, tipo: 'triangle' },
  ],
  goccia: [
    { f: 988, t: 0, d: 0.05 },
    { f: 659, t: 0.06, d: 0.16 },
  ],
  pop: [{ f: 440, t: 0, d: 0.06, tipo: 'square' }],
  silenzioso: [],
};

let contesto: AudioContext | null = null;

/* Sblocca l'audio al primo tocco dell'utente: i browser e le PWA partono con
 * l'AudioContext sospeso finche' non c'e' interazione; senza questo i primi
 * messaggi arrivano in silenzio. Non lancia mai. */
export function attivaAudio(): void {
  if (typeof window === 'undefined') return;
  try {
    const Ctor =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctor) return;
    contesto = contesto || new Ctor();
    if (contesto.state === 'suspended') void contesto.resume();
  } catch {
    /* audio non disponibile: proseguiamo */
  }
}

/* Riproduce un tono. Non lancia mai: l'audio e' un extra, se il browser lo
 * blocca (autoplay policy) proseguiamo in silenzio. */
export function suonaTono(id: string, volume = 0.6): void {
  if (typeof window === 'undefined' || id === 'silenzioso') return;
  const partitura = PARTITURE[id] || PARTITURE.v6;
  if (!partitura || partitura.length === 0) return;
  try {
    const Ctor =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctor) return;
    contesto = contesto || new Ctor();
    if (contesto.state === 'suspended') void contesto.resume();
    const ora = contesto.currentTime;
    for (const nota of partitura) {
      const osc = contesto.createOscillator();
      const guadagno = contesto.createGain();
      osc.type = nota.tipo || 'sine';
      osc.frequency.value = nota.f;
      const v = Math.max(0, Math.min(1, volume));
      guadagno.gain.setValueAtTime(0.0001, ora + nota.t);
      guadagno.gain.linearRampToValueAtTime(v, ora + nota.t + 0.015);
      guadagno.gain.exponentialRampToValueAtTime(0.0001, ora + nota.t + nota.d);
      osc.connect(guadagno);
      guadagno.connect(contesto.destination);
      osc.start(ora + nota.t);
      osc.stop(ora + nota.t + nota.d + 0.05);
    }
  } catch {
    /* audio non disponibile: proseguiamo */
  }
}

function inSilenzioNotturno(i: Impostazioni): boolean {
  if (!i.silenzioDa || !i.silenzioA) return false;
  const minuto = (s: string) => {
    const parti = s.split(':');
    return (Number(parti[0]) || 0) * 60 + (Number(parti[1]) || 0);
  };
  const ora = new Date();
  const adesso = ora.getHours() * 60 + ora.getMinutes();
  const da = minuto(i.silenzioDa);
  const a = minuto(i.silenzioA);
  if (da <= a) return adesso >= da && adesso < a;
  /* Intervallo a cavallo della mezzanotte (es. 22:00 → 07:00). */
  return adesso >= da || adesso < a;
}

/* Un messaggio e' arrivato: suono + vibrazione rispettando le scelte
 * dell'utente, il mute della singola chat e il silenzio notturno.
 * chatApertaVisibile: se l'utente sta gia' guardando quella chat niente
 * suono (lo vedrebbe doppiamente, come WhatsApp). */
export function suonaNotifica(impostazioni: Impostazioni, chatMuta: boolean, chatApertaVisibile: boolean): void {
  if (!impostazioni.notifiche || chatMuta) return;
  if (chatApertaVisibile && typeof document !== 'undefined' && document.visibilityState === 'visible') return;
  if (inSilenzioNotturno(impostazioni)) return;
  suonaTono(impostazioni.tono, impostazioni.volume);
  if (impostazioni.vibrazione && typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
    try {
      navigator.vibrate(120);
    } catch {
      /* non tutti i browser lo permettono */
    }
  }
}

/* Notifica di sistema quando l'app e' in background (il permesso arriva
 * dall'attivazione delle push; il suono qui e' spento: lo fa il tono). */
export function notificaDesktop(titolo: string, corpo: string, mostraAnteprima: boolean): void {
  if (typeof window === 'undefined' || !('Notification' in window)) return;
  if (document.visibilityState === 'visible') return;
  if (Notification.permission !== 'granted') return;
  try {
    new Notification(titolo, { body: mostraAnteprima ? corpo : 'Nuovo messaggio', silent: true });
  } catch {
    /* alcune versioni di Android la vietano dal contesto pagina: copre la push */
  }
}
