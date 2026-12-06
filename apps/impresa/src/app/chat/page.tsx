import dynamic from 'next/dynamic';
import { defaultHomeserver, loadSession } from '@/lib/chat/matrix';
import WarmupGate from '@/components/chat/WarmupGate';

const ChatApp = dynamic(() => import('@/components/chat/ChatApp'), {
  ssr: false,
  loading: () => (
    <div className="flex h-screen items-center justify-center bg-brand-sand">
      <div className="text-sm font-medium text-brand-muted">V6 Chat si sta avviando…</div>
    </div>
  ),
});

export default function Page() {
  return (
    <WarmupGate homeserver={defaultHomeserver()}>
      <ChatApp initialSession={loadSession()} />
    </WarmupGate>
  );
}
