/** @type {import('next').NextConfig} */
const nextConfig = {
  transpilePackages: ['@erpv6/gateway-client', '@erpv6/auth', '@erpv6/ui'],
  experimental: {
    optimizePackageImports: ['lucide-react', '@radix-ui/react-icons'],
    // outputFileTracingExcludes vive sotto experimental in Next 14: a livello
    // root Next la ignorava (warning "Unrecognized key") e l'esclusione di
    // odoo-modules/ dal file tracing non era mai stata realmente attiva.
    outputFileTracingExcludes: {
      '/api/admin/deploy-odoo/**': ['../../odoo-modules/**'],
    },
  },
  images: { formats: ['image/avif', 'image/webp'] },
  compiler: { removeConsole: process.env.NODE_ENV === 'production' },
  // odoo-modules/ e' codice backend Odoo, non serve alla build del
  // frontend: senza questa esclusione il tracciamento file di Next.js
  // prova a leggere l'intera cartella (manifest Python inclusi) e questo
  // ha rotto il deploy su Vercel (ENOENT su un manifest durante il
  // build). L'endpoint che la legge a runtime (api/admin/deploy-odoo)
  // gestisce gia' la cartella assente con un fallback vuoto, quindi
  // escluderla dal bundle non cambia comportamento reale.
  // (nota: la chiave e' stata spostata sotto experimental, dove Next 14
  // la riconosce davvero)
  // 09/09/2026 (ritiro business-plan-pmi/business-plan-startup, dati
  // inventati + form mai collegato a Odoo): redirect() dentro il
  // Server Component di quelle pagine produceva un 307 "lato client"
  // (verificato dal vivo: nessun header Location, il corpo conteneva
  // il marker NEXT_REDIRECT nel payload RSC per il router client-side) -
  // curl/Googlebot non lo seguono affatto, serve un vero redirect HTTP
  // gestito qui, prima che Next.js risolva la pagina.
  async redirects() {
    return [
      { source: '/business-plan-pmi', destination: '/business-plan', permanent: true },
      { source: '/business-plan-startup', destination: '/business-plan', permanent: true },
      // My V6 Sign: l'accesso aziende vive sull'API V6 Sign (stesso dominio
      // dell'app per il token in localStorage), qui il nome pulito da
      // comunicare ai clienti; quando arrivera' il dominio dedicato basta
      // cambiare la destination qui.
      { source: '/myv6sign', destination: 'https://v6-document-api.onrender.com/myv6sign', permanent: false },
      // Porta diretta alla dashboard dedicata V6 Sign (pagina standalone
      // /dashboard sul server API: solo KPI, archivio e libreria, non l'app
      // generale). Chi non ha la sessione viene riportato a /myv6sign.
      { source: '/gestione', destination: 'https://v6-document-api.onrender.com/dashboard', permanent: false },
      // V6 Attend: stessa convenzione di V6 Sign. Tutte le porte vivono qui su
      // www.v6impresa.it (public/attend/, come public/sign/): PWA corsista,
      // registrazione azienda, dashboard azienda e dashboard gestore; le API
      // restano sull'API Render (v6-document-api) chiamate cross-origin, con
      // CORS e verifica passkey multi-origine (V6_ATTEND_ORIGIN) già
      // configurate per questo dominio. Fuori dal middleware Odoo (matcher).
    ];
  },
  // PWA documenti V6 (public/app/): i file statici di public/ non hanno
  // risoluzione di indice di cartella, quindi /app (URL da comunicare e
  // da installare) deve servire /app/index.html. Il ramo /app/* esiste
  // gia' come file statico e non serve rewrite.
  async rewrites() {
    return [
      { source: '/app', destination: '/app/index.html' },
      { source: '/app/gestione', destination: '/app/gestione/index.html' },
      // V6 Sign (public/sign/): PWA di firma per gli invitati — il link
      // dell'email di invito punta a /sign/#invito=<token>, qui si risolve
      // l'indice di cartella come per /app.
      { source: '/sign', destination: '/sign/index.html' },
      // V6 Attend (public/attend/): PWA corsista e dashboard, come /sign e
      // /app/gestione si risolve l'indice di cartella.
      { source: '/attend', destination: '/attend/index.html' },
      { source: '/attend-registrazione', destination: '/attend/registrazione/index.html' },
      { source: '/attend-gestione', destination: '/attend/dashboard/index.html' },
      { source: '/attend-admin', destination: '/attend/gestore/index.html' },
      { source: '/attend-landing', destination: '/attend/landing/index.html' },
      { source: '/attend-docente', destination: '/attend/docente/index.html' },
      // V6 Attend: guida all'integrazione API per le piattaforme LMS
      // (public/attend/api/): checklist, curl copiabili, errori e quote.
      { source: '/attend-api', destination: '/attend/api/index.html' },
      // V6 Sign as a Service: landing + registrazione aziende, canonica qui
      // (public/sign/partner/) come le porte Attend; chiama l'API Render
      // cross-origin. La copia sull'API resta come fallback.
      { source: '/sign-landing', destination: '/sign/partner/index.html' },
    ];
  },
}
module.exports = nextConfig
