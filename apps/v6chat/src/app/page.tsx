import dynamic from 'next/dynamic';
import { loadSession } from '@/lib/matrix';

const ChatApp = dynamic(() => import('@/components/ChatApp'), {
  ssr: false,
  loading: () => (
    <div className="flex h-screen items-center justify-center bg-brand-sand">
      <div className="text-sm font-medium text-brand-muted">V6 Chat si sta avviando…</div>
    </div>
  ),
});

export default function Page() {
  return <ChatApp initialSession={loadSession()} />;
}
