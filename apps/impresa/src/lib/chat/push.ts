/* Web Push lato PWA: chiede il permesso di notifica, si iscrive con la chiave
 * VAPID pubblicata dall'API (POST /api/chat/push/chiave) e consegna
 * l'abbonamento all'API (POST /api/chat/push/registra): e' poi l'API a salvarlo
 * in account_data Matrix e a registrare il pusher su Synapse. */

export function urlBase64ToUint8Array(base64: string): Uint8Array {
  const padding = '='.repeat((4 - (base64.length % 4)) % 4);
  const base64Url = (base64 + padding).replace(/-/g, '+').replace(/_/g, '/');
  const raw = window.atob(base64Url);
  const output = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) {
    output[i] = raw.charCodeAt(i);
  }
  return output;
}

/* La gateway push vive sull'API (https://host/_matrix/push/v1/notify):
 * per tenere sveglio il servizio free di Render bussiamo alla sua /api/health. */
export function keepGatewayAwake(gatewayUrl: string): void {
  if (!gatewayUrl || typeof window === 'undefined') return;
  try {
    const salute = new URL(gatewayUrl).origin + '/api/health';
    fetch(salute, { mode: 'no-cors' }).catch(() => undefined);
  } catch {
    /* URL di gateway malformato: silenzioso. */
  }
}

export async function enablePush(
  chiaveVapid: string,
  registra: (sottoscrizioneJson: string) => Promise<void>,
): Promise<'granted' | 'denied' | 'unsupported' | 'errore'> {
  if (typeof window === 'undefined' || !('serviceWorker' in navigator) || !('PushManager' in window)) {
    return 'unsupported';
  }
  if (Notification.permission === 'denied') {
    return 'denied';
  }
  const permission = Notification.permission === 'granted' ? 'granted' : await Notification.requestPermission();
  if (permission !== 'granted') {
    return 'denied';
  }

  try {
    const registration = await navigator.serviceWorker.register('/chat/sw.js');
    await navigator.serviceWorker.ready;

    const existing = await registration.pushManager.getSubscription();
    const subscription =
      existing ||
      (await registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(chiaveVapid) as BufferSource,
      }));

    await registra(JSON.stringify(subscription));
    return 'granted';
  } catch {
    return 'errore';
  }
}
