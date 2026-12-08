# V6 Call — checklist del telefono aziendale V6

V6 Call è il futuro **telefono aziendale V6**: un fork bianco di Linphone con la pelle V6, che dialoga con V6 Chat. Decisioni di prodotto già prese:

- il nome che l'agente vede è sempre **V6 Call**: mai chiedere di "scaricare Linphone";
- le chiamate 1:1 **dentro V6 Chat** esistono già (WebRTC con signaling Matrix, vedi README) e restano il primo gradino: V6 Call aggiunge la telefonata SIP vera (numeri PSTN, trunk, IVR);
- l'installazione avviene come massimo così: *V6 Chat → "Attiva V6 Call" → store → provisioning automatico (QR o link)* — nessuna app può installarne silenziosamente un'altra.

## Profondità d'integrazione (scelte fatte)

| Livello | Cosa è | Decisione |
|---|---|---|
| **White-label (fork)** | Fork del client Linphone Android/iOS con branding e comportamenti V6 | ✅ scelta: "V6 Call", fork bianco |
| Server SIP proprio | Flexisip o provider con trunk numerico | fase 2: provider italiano o Flexisip su VPS (4–6 €/mese). **Mai Render free** (sleep + disco ephemeral) |
| SDK embedded | Linphone SDK dentro la PWA/app | fase futura |

## Licenza (letta prima di partire)

Linphone (client e SDK) è **GPL v3**: il fork V6 Call va pubblicato **open source** (si possono tenere privati solo logo, nomi e risorse grafiche se distribuite separatamente). Alternativa: **licenza commerciale Belledonne** (a pagamento) per restare closed source. Da decidere esplicitamente prima del primo rilascio dello store.

## Checklist fork Android (`linphone-android`)

1. **Clone e build**: fork del repo upstream, build Gradle con il proprio keystore (signing config separato da quello debug).
2. **Rebrand**: nome app "V6 Call", icona (manifest + mipmap), splash, colori tema V6 (brand-navy/orange), rimozione/rinominazione di ogni testo "Linphone".
3. **Disattivare la chat interna**: Linphone ha una messaggistica SIP propria — nasconderla o disabilitarla (il messaggio resta in V6 Chat, non duplichiamo).
4. **Provisioning remoto**: Linphone supporta configurazione remota via **URL XML** (campo "provisioning" nelle impostazioni) e per QR si usa un URL `linphone-config://` che l'app importa. In V6 Chat (rubrica) generiamo quel link/QR con i dati account dell'agente.
5. **Account**: SIP domain + proxy del provider (o Flexisip); credenziali create a mano o via provisioning.
6. **Deep link** `sip:` dalla rubrica V6: intent filter sul fork per aprire direttamente la chiamata.
7. **Test**: chiamata outbound/inbound, NAT (STUN/TURN del provider), notifiche push (Firebase nel fork), background/Doze.

## Checklist fork iOS (`linphone-iphone`)

1. Fork con Xcode, bundle ID `it.v6impresa.v6call`, capability push (APNs VoIP, PushKit).
2. Rebrand come sopra (asset catalog, Info.plist `CFBundleDisplayName`).
3. Provisioning XML/QR identico ad Android.
4. Test su iPhone reale (CallKit, interruzione chiamata, do not disturb).

## Account store

- **Google Play**: 25 $ una tantum (account sviluppatore).
- **Apple Developer**: 99 $/anno.
- Le build vengono pubblicate dal fork (non da Belledonne): aggiornamenti gestiti da noi.

## Provisioning dal lato V6 Chat (fase 2)

- Nella rubrica aziendale, accanto a ogni agente, un pulsante "V6 Call": mostra il **QR** (o invia il **link**) con l'URL di provisioning XML precompilato.
- L'URL di provisioning punta a un piccolo endpoint nostro (VPS o serverless con storage durevole) che genera l'XML con proxy/domain/credenziali — non il servizio API su Render free (RAM volatile, disco ephemeral).

## Fase futura: SDK

Se V6 Chat diventa app nativa (TWA/Capacitor prima, nativo poi), l'SDK Linphone si embedda direttamente e V6 Call smette di esistere come app separata: chiamate SIP dentro la stessa app V6.
