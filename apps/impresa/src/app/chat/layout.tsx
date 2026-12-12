import type { Metadata, Viewport } from 'next';

export const metadata: Metadata = {
  title: 'V6 Chat',
  description: 'Messaggistica enterprise V6: tavoli e chat di lavoro per i team V6.',
  manifest: '/chat/manifest.webmanifest',
  appleWebApp: {
    capable: true,
    statusBarStyle: 'black-translucent',
    title: 'V6 Chat',
  },
  icons: {
    icon: '/chat/icons/icon.svg',
    apple: '/chat/icons/icon.svg',
  },
  robots: {
    index: false,
    follow: false,
  },
};

export const viewport: Viewport = {
  themeColor: '#1a2744',
  width: 'device-width',
  initialScale: 1,
  maximumScale: 1,
  userScalable: false,
  // viewport-fit cover: con la statusBar black-translucent la PWA disegna
  // sotto status bar e home indicator; senza cover le env(safe-area-inset-*)
  // valgono 0 e l'header resta nascosto dietro la status bar (verificato
  // sul telefono: "non si vede la parte alta" + banda chiara sotto).
  viewportFit: 'cover',
};

export default function ChatLayout({ children }: { children: React.ReactNode }) {
  return <>{children}</>;
}
