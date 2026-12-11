/* Unit test del client API di V6 Chat (ruoli.ts): ogni funzione deve chiamare
 * l'endpoint giusto con il token di sessione nel body e degradare senza
 * lanciare quando il server risponde male o non risponde. Copre in
 * particolare il contratto del debrief (il motivo dell'API deve arrivare al
 * client: e' il cuore del fix del deadlock #121) e le funzioni pure
 * (linkCalendario, generaPassword, etichettaRuolo, ruoliAssegnabili).
 * Avvio: node v6chat/tests/unit-ruoli.js (nessuna dipendenza, Node >= 22). */

const BASE = 'http://api-v6test:8899';
process.env.NEXT_PUBLIC_V6CHAT_API = BASE;

import {
  chatApiBase,
  chiSono,
  preparaDebrief,
  debriefGuidatoV6,
  assegnaRuolo,
  creaUtenteEsterno,
  creaAgente,
  listaCallV6,
  segnalaCall,
  programmaCall,
  programmaMessaggio,
  leggiAudit,
  leggiKpi,
  firmaDebriefConSign,
  chiediAiuto,
  richiediRiassunto,
  salvaAiReparto,
  statoPushV6,
  attivaPushV6,
  disattivaPushV6,
  debriefEmailV6,
  resetPasswordChat,
  statoGoogle,
  avviaCollegamentoGoogle,
  scollegaGoogleAccount,
  linkCalendario,
  generaPassword,
  etichettaRuolo,
  ruoliAssegnabili,
} from '../../apps/impresa/src/lib/chat/ruoli.ts';

/* ─── Stub di fetch: registra le chiamate e risponde con un piano ─── */

let chiamate = [];
let totaleChiamate = 0;
let risposta = { ok: true, status: 200, json: {} };

function rispondiCon(r) {
  risposta = r;
}

function rispostaJson(obj, ok = true, status = 200) {
  return { ok, status, json: async () => obj, blob: async () => ({}) };
}

globalThis.fetch = async (url, opts) => {
  const corpo = opts && opts.body ? JSON.parse(opts.body) : null;
  totaleChiamate += 1;
  chiamate.push({ url: String(url), method: (opts && opts.method) || 'GET', headers: (opts && opts.headers) || {}, corpo });
  return typeof risposta === 'function' ? risposta(url, corpo) : risposta;
};

/* ─── Verifiche ─── */

let pass = 0;
let fail = 0;
function ok(cond, msg) {
  if (cond) {
    pass += 1;
    console.log('  \u2713 ' + msg);
  } else {
    fail += 1;
    console.error('  \u2717 ' + msg);
  }
}

const T = 'tok-di-prova';

async function main() {
  console.log('\n[u1] Base API e trasporto');

  ok(chatApiBase() === BASE, 'chatApiBase usa NEXT_PUBLIC_V6CHAT_API');
  delete process.env.NEXT_PUBLIC_V6CHAT_API;
  ok(chatApiBase() === 'https://v6-document-api.onrender.com/api', 'chatApiBase senza env cade sull\'API pubblica');
  process.env.NEXT_PUBLIC_V6CHAT_API = BASE;

  chiamate = [];
  rispondiCon(rispostaJson({ ok: true }));
  await assegnaRuolo(T, '@maria:v6test', 'chief', 'vendite');
  ok(chiamate.length === 1 && chiamate[0].method === 'POST', 'assegnaRuolo fa una POST');
  ok(chiamate[0].url === BASE + '/chat/ruolo', 'assegnaRuolo chiama /chat/ruolo');
  ok(chiamate[0].corpo.token === T && chiamate[0].corpo.utente === '@maria:v6test' && chiamate[0].corpo.ruolo === 'chief' && chiamate[0].corpo.reparto === 'vendite', 'assegnaRuolo manda token, utente, ruolo e reparto');
  ok(chiamate[0].headers['Content-Type'] === 'application/json', 'il body viene inviato come JSON');

  console.log('\n[u2] chiSono: mappatura e degrado silenzioso');

  rispondiCon(rispostaJson({
    ok: true,
    utente: '@tony:v6test',
    ruolo: 'superadmin',
    reparto: 'direzione',
    puoCreareTavolo: true,
    puoCreareEsterni: true,
    puoGestireRuoli: true,
    contatti: [{ utente: '@m:v6test', ruolo: 'agente' }],
    bot: '@v6bot:v6test',
    comunicazioni: '!com:v6test',
    aiBase: 'mistral',
    ai: [{ reparto: 'vendite', provider: 'mistral', model: 'm', conChiave: true }],
  }));
  chiamate = [];
  const io = await chiSono(T);
  ok(!!io && io.ruolo === 'superadmin' && io.reparto === 'direzione' && io.puoGestireRuoli === true, 'chiSono mappa ruolo, reparto e poteri');
  ok(io.bot === '@v6bot:v6test' && io.comunicazioni === '!com:v6test' && io.aiBase === 'mistral' && Array.isArray(io.ai), 'chiSono porta bot, comunicazioni e config AI');
  ok(chiamate[0].url === BASE + '/chat/utente' && chiamate[0].corpo.token === T, 'chiSono chiama /chat/utente con il token');

  rispondiCon(rispostaJson({}, false, 401));
  ok((await chiSono(T)) === null, 'chiSono con 401 -> null (mai throw)');
  rispondiCon(rispostaJson({ ok: false }));
  ok((await chiSono(T)) === null, 'chiSono con data.ok falso -> null');
  rispondiCon(async () => { throw new Error('giu'); });
  ok((await chiSono(T)) === null, 'chiSono con server irraggiungibile -> null (fail-open)');

  console.log('\n[u3] Debrief: il motivo dell\'API arriva al client (fix #121)');

  rispondiCon(rispostaJson({ ok: true, versione: 3, aggiornamento: true }));
  chiamate = [];
  const dOk = await preparaDebrief(T, '!r1:v6test');
  ok(dOk.ok === true && dOk.versione === 3 && dOk.aggiornamento === true, 'preparaDebrief ok con versione e aggiornamento');
  ok(chiamate[0].url === BASE + '/chat/debrief' && chiamate[0].corpo.token === T && chiamate[0].corpo.roomId === '!r1:v6test', 'preparaDebrief chiama /chat/debrief con token e roomId');

  rispondiCon(rispostaJson({ ok: false, motivo: 'ai_non_configurata', error: 'AI non configurata' }, false, 400));
  const dMotivo = await preparaDebrief(T, '!r1:v6test');
  ok(dMotivo.ok === false && dMotivo.motivo === 'ai_non_configurata' && !!dMotivo.error, 'preparaDebrief preserva il motivo: il client sa quando tacere e scrivere a mano');

  rispondiCon(async () => { throw new Error('giu'); });
  const dGiu = await preparaDebrief(T, '!r1:v6test');
  ok(dGiu.ok === false && dGiu.error === 'Server non raggiungibile: riprova tra poco.', 'preparaDebrief con server giu -> messaggio di rete, niente throw');

  rispondiCon(rispostaJson({ ok: true, completa: true, step: 4, totale: 4, versione: 2, aggiornamento: true, testo: 'Riassunto' }));
  const g = await debriefGuidatoV6(T, '!r1:v6test', 'risposta', { risposta: 'fatto' });
  ok(g.ok === true && g.completa === true && g.versione === 2 && g.testo === 'Riassunto', 'debriefGuidatoV6 restituisce il passo del server (completa, versione, testo)');
  ok(chiamate[chiamate.length - 1].corpo.azione === 'risposta' && chiamate[chiamate.length - 1].corpo.risposta === 'fatto', 'debriefGuidatoV6 manda azione e risposta nel body');

  rispondiCon(rispostaJson({ ok: false, motivo: 'fuori_dalla_chat' }, false, 403));
  const gFuori = await debriefGuidatoV6(T, '!r1:v6test', 'avvia');
  ok(gFuori.ok === false && gFuori.motivo === 'fuori_dalla_chat', 'debriefGuidatoV6 espone il motivo dell\'API anche in errore');

  console.log('\n[u4] Errori del server tradotti senza lanciare');

  rispondiCon(rispostaJson({ ok: false, error: 'ruolo non assegnabile' }, false, 403));
  const aErr = await assegnaRuolo(T, '@m:v6test', 'superadmin');
  ok(aErr.ok === false && aErr.error === 'ruolo non assegnabile', 'assegnaRuolo riporta l\'errore del server');
  rispondiCon(rispostaJson({}, false, 500));
  const a500 = await assegnaRuolo(T, '@m:v6test', 'chief');
  ok(a500.ok === false && a500.error === 'Errore 500', 'assegnaRuolo senza errore nel body -> Errore <status>');
  rispondiCon(rispostaJson({ ok: true, utente: '@est:v6test' }));
  const eOk = await creaUtenteEsterno(T, 'Esterno', 'pw');
  ok(eOk.ok === true && eOk.utente === '@est:v6test', 'creaUtenteEsterno ritorna l\'utente creato');
  rispondiCon(rispostaJson({ ok: true, utente: '@a:v6test', password: 'segreto', emailInviata: true }));
  const ag = await creaAgente(T, { nome: 'Agente Uno', ruolo: 'agente', email: 'a@v6.it' });
  ok(ag.ok === true && ag.utente === '@a:v6test' && ag.password === 'segreto' && ag.emailInviata === true, 'creaAgente porta credenziali ed esito email');

  console.log('\n[u5] Calendario, messaggi programmati, audit e KPI');

  rispondiCon(rispostaJson({ ok: true, call: [{ callId: 'c1' }] }));
  const cl = await listaCallV6(T);
  ok(cl.ok === true && cl.call.length === 1 && chiamate[chiamate.length - 1].url === BASE + '/chat/calendario', 'listaCallV6 porta le call del calendario');
  rispondiCon(rispostaJson({ ok: true, call: 'non-array' }));
  ok((await listaCallV6(T)).call.length === 0, 'listaCallV6 con call non-array -> array vuoto');
  rispondiCon(rispostaJson({ ok: true }));
  chiamate = [];
  await segnalaCall(T, '!r1:v6test', 'terminata');
  ok(chiamate[0].corpo.azione === 'terminata' && chiamate[0].corpo.roomId === '!r1:v6test', 'segnalaCall manda l\'azione nel body');
  await programmaCall(T, '!r1:v6test', { titolo: 'Call', inizio: 1, fine: 2 });
  ok(chiamate[1].corpo.azione === 'programmata' && chiamate[1].corpo.titolo === 'Call', 'programmaCall manda azione programmata e i dati');
  await programmaMessaggio(T, '!r1:v6test', { testo: 'Ciao', inviaAlle: 123 });
  ok(chiamate[2].url === BASE + '/chat/messaggio/programmato' && chiamate[2].corpo.inviaAlle === 123, 'programmaMessaggio chiama /chat/messaggio/programmato');
  rispondiCon(rispostaJson({ ok: true, voci: [{ tipo: 'ruolo', ts: 1 }] }));
  const au = await leggiAudit(T);
  ok(au.ok === true && au.voci.length === 1, 'leggiAudit porta le voci');
  rispondiCon(rispostaJson({ ok: true, voci: null }));
  ok((await leggiAudit(T)).voci.length === 0, 'leggiAudit con voci assenti -> array vuoto');
  rispondiCon(rispostaJson({ ok: true }));
  ok((await leggiKpi(T)).ok === false, 'leggiKpi senza kpi nel body -> non ok (niente classifica inventata)');
  rispondiCon(rispostaJson({ ok: true, kpi: { utenti: [], totali: { chat: 0, debrief: 0, messaggi: 0 } } }));
  const kpi = await leggiKpi(T);
  ok(kpi.ok === true && Array.isArray(kpi.kpi.utenti), 'leggiKpi porta la classifica');
  rispondiCon(rispostaJson({ ok: true, link: 'https://v6.it/#invito=x' }));
  const fSign = await firmaDebriefConSign(T, '!r1:v6test');
  ok(fSign.ok === true && fSign.link.includes('#invito='), 'firmaDebriefConSign porta il link di firma');
  ok(chiamate[chiamate.length - 1].url === BASE + '/chat/debrief/firma', 'firmaDebriefConSign chiama /chat/debrief/firma');

  console.log('\n[u6] AI dei reparti, guida, riassunto e push');

  rispondiCon(rispostaJson({ ok: true }));
  ok((await salvaAiReparto(T, { reparto: 'vendite', provider: 'mistral', key: '', model: 'm' })).ok === true, 'salvaAiReparto ok');
  ok(chiamate[chiamate.length - 1].url === BASE + '/chat/ai' && chiamate[chiamate.length - 1].corpo.reparto === 'vendite', 'salvaAiReparto chiama /chat/ai col reparto');
  rispondiCon(rispostaJson({ ok: true }));
  ok((await chiediAiuto(T, '!r1:v6test', 'debrief')).ok === true, 'chiediAiuto ok');
  rispondiCon(rispostaJson({}, false, 400));
  ok((await chiediAiuto(T, '!r1:v6test', 'zz')).ok === false, 'chiediAiuto in errore non lancia');
  rispondiCon(rispostaJson({ ok: true, testo: 'Ecco il punto.' }));
  const ri = await richiediRiassunto(T, '!r1:v6test');
  ok(ri.ok === true && ri.testo === 'Ecco il punto.', 'richiediRiassunto porta il testo');
  rispondiCon(rispostaJson({ ok: false, motivo: 'pochi_messaggi' }, false, 400));
  ok((await richiediRiassunto(T, '!r1:v6test')).error === 'Troppo pochi messaggi da riassumere.', 'richiediRiassunto traduce il motivo in messaggio umano');
  rispondiCon(rispostaJson({ ok: true, attivo: true, chiavePubblica: 'BPk', gateway: 'https://gw' }));
  const pu = await statoPushV6(T);
  ok(pu.ok === true && pu.attivo === true && pu.chiavePubblica === 'BPk' && pu.gateway === 'https://gw', 'statoPushV6 porta chiave VAPID e gateway');
  chiamate = [];
  const sottoscrizione = { endpoint: 'https://gw/1', keys: { p256dh: 'k', auth: 'a' } };
  ok((await attivaPushV6(T, sottoscrizione, 'iPhone')).ok === true, 'attivaPushV6 ok');
  ok(chiamate[0].corpo.sottoscrizione.endpoint === 'https://gw/1' && chiamate[0].corpo.dispositivo === 'iPhone', 'attivaPushV6 manda sottoscrizione e dispositivo');
  ok((await disattivaPushV6(T)).ok === true, 'disattivaPushV6 ok');
  rispondiCon(rispostaJson({ ok: true, oggetto: 'Debrief', agenti: [{ utente: '@m:v6test', email: 'm@v6.it' }] }));
  const em = await debriefEmailV6(T, '!r1:v6test', 'anteprima');
  ok(em.ok === true && em.oggetto === 'Debrief' && em.agenti.length === 1, 'debriefEmailV6 anteprima porta oggetto e agenti');
  rispondiCon(rispostaJson({ ok: true, destinatari: ['m@v6.it'], allegato: true }));
  const emInv = await debriefEmailV6(T, '!r1:v6test', 'invia', { ccAgenti: ['m@v6.it'], allega: true });
  ok(emInv.ok === true && emInv.allegato === true && chiamate[chiamate.length - 1].corpo.allega === true, 'debriefEmailV6 invia manda cc e allega');

  console.log('\n[u7] Google, reset password e funzioni pure');

  rispondiCon(rispostaJson({ ok: true, connesso: true, email: 'io@v6.it' }));
  const gs = await statoGoogle(T);
  ok(gs.ok === true && gs.connesso === true && gs.email === 'io@v6.it', 'statoGoogle porta connessione ed email');
  rispondiCon(rispostaJson({ ok: true, url: 'https://oauth' }));
  ok((await avviaCollegamentoGoogle(T)).url === 'https://oauth', 'avviaCollegamentoGoogle porta l\'URL OAuth');
  rispondiCon(rispostaJson({ ok: true }));
  ok((await scollegaGoogleAccount(T)).ok === true, 'scollegaGoogleAccount ok');
  chiamate = [];
  rispondiCon(rispostaJson({ ok: true }));
  ok((await resetPasswordChat('@u:v6test', 'nuova', '123456')).ok === true, 'resetPasswordChat ok');
  ok(chiamate[0].url === BASE + '/chat/password/dimenticata' && chiamate[0].corpo.totp === '123456' && !('token' in chiamate[0].corpo), 'resetPasswordChat non manda token di sessione (l\'utente non ha la sessione)');

  const lk = linkCalendario({ titolo: 'Call vendite', inizio: new Date(2026, 2, 5, 9, 30).getTime(), fine: new Date(2026, 2, 5, 10, 0).getTime(), note: 'note', emails: ['a@v6.it', 'b@v6.it'] });
  ok(lk.startsWith('https://calendar.google.com/calendar/render?'), 'linkCalendario punta a Google Calendar');
  const q = new URL(lk).searchParams;
  ok(q.get('action') === 'TEMPLATE' && q.get('text') === 'Call vendite', 'linkCalendario con action TEMPLATE e titolo');
  ok(q.get('dates') === '20260305T093000/20260305T100000', 'linkCalendario formatta le date a minuti');
  ok(q.get('add') === 'a@v6.it,b@v6.it' && q.get('conferenceData') === '1' && q.get('details') === 'note', 'linkCalendario con invitati, Meet e note');

  const pw = generaPassword();
  ok(pw.length === 14 && /^[abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789]{14}$/.test(pw), 'generaPassword: 14 caratteri senza caratteri ambigui');
  ok(generaPassword() !== pw || generaPassword() !== pw, 'generaPassword non ripete la stessa password');

  ok(etichettaRuolo('superadmin') === 'Super amministratore' && etichettaRuolo('admin') === 'Amministrazione' && etichettaRuolo('chief') === 'Chief agent' && etichettaRuolo('esterno') === 'Controparte' && etichettaRuolo('agente') === 'Agente', 'etichettaRuolo mappa tutti i ruoli');
  ok(JSON.stringify(ruoliAssegnabili('superadmin')) === JSON.stringify(['superadmin', 'admin', 'chief', 'agente', 'esterno']), 'ruoliAssegnabili: il superadmin assegna tutto');
  ok(JSON.stringify(ruoliAssegnabili('admin')) === JSON.stringify(['chief', 'agente', 'esterno']), 'ruoliAssegnabili: l\'amministrazione solo sotto di se');
  ok(ruoliAssegnabili('agente').length === 0 && ruoliAssegnabili('esterno').length === 0, 'ruoliAssegnabili: agente ed esterno non assegnano nulla');

  /* Contratto trasversale: tutte le chiamate registrate sono POST JSON. */
  ok(totaleChiamate > 20 && chiamate.every((c) => c.method === 'POST'), 'tutte le chiamate API sono POST');

  console.log('\n\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500');
  console.log(`${pass} test superati, ${fail} falliti`);
  process.exit(fail ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
