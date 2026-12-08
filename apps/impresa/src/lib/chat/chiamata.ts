/* Chiamate WebRTC 1:1 dentro V6 Chat (stile WhatsApp/Telegram: audio dentro
 * la chat che stai gia' usando). Il signaling viaggia come eventi Matrix nella
 * room stessa (m.call.invite / answer / candidates / hangup), quindi non serve
 * alcun server aggiuntivo: tutto passa dal homeserver Synapse che gia' usiamo.
 * Limite dichiarato: senza TURN le chiamate possono fallire dietro NAT
 * particolarmente restrittivi (STUN pubblico di Google e' l'unico server ICE). */

export type StatoChiamataStato = 'in-corso' | 'in-arrivo' | 'attiva';

export interface StatoChiamata {
  stato: StatoChiamataStato;
  callId: string;
  roomId: string;
  peer: string;
  avviataDaMe: boolean;
  iniziataAlle?: number;
}

const TIMEOUT_INVITO_MS = 45_000;
const TIMEOUT_INVITO_RICEVUTO_MS = 60_000;

type InviaEvento = (roomId: string, tipo: string, content: unknown) => Promise<void>;

export class GestoreChiamata {
  private invia: InviaEvento;
  private onCambia: (stato: StatoChiamata | null) => void;
  private onFlussoRemoto: (flusso: MediaStream) => void;
  private onFine: (roomId: string) => void;
  private mioId: string;

  private stato: StatoChiamata | null = null;
  private pc: RTCPeerConnection | null = null;
  private flussoLocale: MediaStream | null = null;
  private candidatiInAttesa: RTCIceCandidateInit[] = [];
  private timer: ReturnType<typeof setTimeout> | null = null;
  private sdpOfferta = '';

  constructor(opts: {
    invia: InviaEvento;
    onCambia: (stato: StatoChiamata | null) => void;
    onFlussoRemoto: (flusso: MediaStream) => void;
    onFine: (roomId: string) => void;
    mioId: string;
  }) {
    this.invia = opts.invia;
    this.onCambia = opts.onCambia;
    this.onFlussoRemoto = opts.onFlussoRemoto;
    this.onFine = opts.onFine;
    this.mioId = opts.mioId;
  }

  private aggiorna(stato: StatoChiamata | null): void {
    this.stato = stato;
    this.onCambia(stato);
  }

  private nuovoPeer(): RTCPeerConnection {
    const pc = new RTCPeerConnection({ iceServers: [{ urls: 'stun:stun.l.google.com:19302' }] });
    pc.onicecandidate = (ev) => {
      if (ev.candidate && this.stato) {
        void this.invia(this.stato.roomId, 'm.call.candidates', {
          call_id: this.stato.callId,
          candidates: [ev.candidate.toJSON()],
        }).catch(() => undefined);
      }
    };
    pc.ontrack = (ev) => {
      const flusso = ev.streams[0];
      if (flusso) this.onFlussoRemoto(flusso);
    };
    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'failed') {
        void this.riattacca('errore');
      }
    };
    return pc;
  }

  private async microfono(): Promise<MediaStream> {
    return navigator.mediaDevices.getUserMedia({ audio: true, video: false });
  }

  private ripulisci(): void {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    this.pc?.close();
    this.pc = null;
    this.flussoLocale?.getTracks().forEach((t) => t.stop());
    this.flussoLocale = null;
    this.candidatiInAttesa = [];
  }

  async chiama(roomId: string, peer: string): Promise<void> {
    if (this.stato) return;
    const callId = `v6-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    this.aggiorna({ stato: 'in-corso', callId, roomId, peer, avviataDaMe: true });
    try {
      this.flussoLocale = await this.microfono();
      const pc = this.nuovoPeer();
      this.pc = pc;
      this.flussoLocale.getTracks().forEach((t) => pc.addTrack(t, this.flussoLocale!));
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      await this.invia(roomId, 'm.call.invite', {
        call_id: callId,
        offer: { type: offer.type, sdp: offer.sdp },
        lifetime: TIMEOUT_INVITO_MS,
        invitato: peer,
      });
      this.timer = setTimeout(() => {
        if (this.stato?.stato === 'in-corso') {
          void this.invia(roomId, 'm.call.hangup', { call_id: callId, reason: 'timeout' }).catch(() => undefined);
          this.ripulisci();
          this.aggiorna(null);
        }
      }, TIMEOUT_INVITO_MS);
    } catch {
      this.ripulisci();
      this.aggiorna(null);
      throw new Error('Microfono non disponibile o permesso negato');
    }
  }

  /* Route di tutti gli eventi m.call.* che arrivano dal long-poll. Gli eventi
   * nostri stessi vengono ignorati (il sender coincide con me). */
  async gestisci(ev: {
    type?: string;
    sender?: string;
    room_id?: string;
    content?: Record<string, unknown>;
  }): Promise<void> {
    if (!ev.type?.startsWith('m.call.') || ev.sender === this.mioId) return;
    const content = ev.content || {};
    const callId = typeof content.call_id === 'string' ? content.call_id : '';
    if (!callId) return;

    if (ev.type === 'm.call.invite') {
      if (this.stato) {
        if (this.stato.roomId) {
          await this.invia(this.stato.roomId, 'm.call.hangup', { call_id: callId, reason: 'occupato' }).catch(() => undefined);
        }
        return;
      }
      const roomId = ev.room_id || '';
      const peer = ev.sender || '';
      const offerta = content.offer as { type?: string; sdp?: string } | undefined;
      this.sdpOfferta = offerta?.sdp || '';
      this.aggiorna({ stato: 'in-arrivo', callId, roomId, peer, avviataDaMe: false });
      this.timer = setTimeout(() => {
        if (this.stato?.stato === 'in-arrivo') {
          this.ripulisci();
          this.aggiorna(null);
        }
      }, TIMEOUT_INVITO_RICEVUTO_MS);
      return;
    }

    if (ev.type === 'm.call.answer') {
      if (this.stato?.callId !== callId || !this.stato.avviataDaMe || !this.pc) return;
      const risposta = content.answer as { type?: string; sdp?: string } | undefined;
      if (risposta?.sdp) {
        await this.pc.setRemoteDescription({ type: 'answer', sdp: risposta.sdp }).catch(() => undefined);
        for (const c of this.candidatiInAttesa.splice(0)) {
          await this.pc.addIceCandidate(c).catch(() => undefined);
        }
        if (this.timer) {
          clearTimeout(this.timer);
          this.timer = null;
        }
        this.aggiorna({ ...this.stato, stato: 'attiva', iniziataAlle: Date.now() });
      }
      return;
    }

    if (ev.type === 'm.call.candidates') {
      if (this.stato?.callId !== callId || !this.pc) return;
      const candidates = (content.candidates as RTCIceCandidateInit[] | undefined) || [];
      for (const c of candidates) {
        if (this.pc.remoteDescription) {
          await this.pc.addIceCandidate(c).catch(() => undefined);
        } else {
          this.candidatiInAttesa.push(c);
        }
      }
      return;
    }

    if (ev.type === 'm.call.hangup') {
      if (this.stato?.callId !== callId) return;
      const roomId = this.stato.roomId;
      this.ripulisci();
      this.aggiorna(null);
      this.onFine(roomId);
    }
  }

  async rispondi(): Promise<void> {
    if (this.stato?.stato !== 'in-arrivo') return;
    const { roomId, callId, peer } = this.stato;
    try {
      this.flussoLocale = await this.microfono();
      const pc = this.nuovoPeer();
      this.pc = pc;
      this.flussoLocale.getTracks().forEach((t) => pc.addTrack(t, this.flussoLocale!));
      await pc.setRemoteDescription({ type: 'offer', sdp: this.sdpOfferta });
      const answer = await pc.createAnswer();
      await pc.setLocalDescription(answer);
      await this.invia(roomId, 'm.call.answer', { call_id: callId, answer: { type: answer.type, sdp: answer.sdp } });
      for (const c of this.candidatiInAttesa.splice(0)) {
        await pc.addIceCandidate(c).catch(() => undefined);
      }
      if (this.timer) {
        clearTimeout(this.timer);
        this.timer = null;
      }
      this.aggiorna({ stato: 'attiva', callId, roomId, peer, avviataDaMe: false, iniziataAlle: Date.now() });
    } catch {
      this.ripulisci();
      this.aggiorna(null);
      throw new Error('Microfono non disponibile o permesso negato');
    }
  }

  async rifiuta(): Promise<void> {
    if (this.stato?.stato !== 'in-arrivo') return;
    const { roomId, callId } = this.stato;
    this.ripulisci();
    this.aggiorna(null);
    await this.invia(roomId, 'm.call.hangup', { call_id: callId, reason: 'rifiutata' }).catch(() => undefined);
  }

  async riattacca(motivo?: string): Promise<void> {
    if (!this.stato) return;
    const { roomId, callId } = this.stato;
    this.ripulisci();
    this.aggiorna(null);
    await this.invia(roomId, 'm.call.hangup', { call_id: callId, reason: motivo || 'riattaccata' }).catch(() => undefined);
    this.onFine(roomId);
  }
}
