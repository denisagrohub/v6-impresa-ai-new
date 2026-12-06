export const PUSH_APP_ID = 'it.v6.chat.web';

export function pushConfigured(): boolean {
  return Boolean(
    process.env.NEXT_PUBLIC_V6CHAT_VAPID_PUBLIC_KEY && process.env.NEXT_PUBLIC_V6CHAT_PUSH_GATEWAY,
  );
}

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

export function keepGatewayAwake(): void {
  const gateway = process.env.NEXT_PUBLIC_V6CHAT_PUSH_GATEWAY;
  if (!gateway || typeof window === 'undefined') return;
  fetch(`${gateway}/health`, { mode: 'no-cors' }).catch(() => undefined);
}

export async function enablePush(
  registerPusher: (subscriptionJson: string, gatewayUrl: string) => Promise<void>,
): Promise<'granted' | 'denied' | 'unsupported'> {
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

  const registration = await navigator.serviceWorker.register('/chat/sw.js');
  await navigator.serviceWorker.ready;

  const vapidKey = process.env.NEXT_PUBLIC_V6CHAT_VAPID_PUBLIC_KEY as string;
  const existing = await registration.pushManager.getSubscription();
  const subscription =
    existing ||
    (await registration.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlBase64ToUint8Array(vapidKey) as BufferSource,
    }));

  await registerPusher(JSON.stringify(subscription), process.env.NEXT_PUBLIC_V6CHAT_PUSH_GATEWAY as string);
  return 'granted';
}
