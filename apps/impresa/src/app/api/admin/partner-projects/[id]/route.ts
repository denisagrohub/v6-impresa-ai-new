import { NextResponse } from 'next/server';
import { odoo } from '@/lib/odoo/api-adapter';
import { callOdooAPI } from '@/lib/odoo-adapter';

// 17/09/2026 (Denis): separati "partners" (controparti reali, tab Persone/Parti)
// da "subprojects" (rami operativi con pipeline propria, es. Acquisizione Aziende).
// Aggiunti al PATCH i campi settings: child_kind default, owner, access.
export async function GET(request: Request, { params }: { params: { id: string } }) {
  const id = parseInt(params.id, 10);
  if (!id) return NextResponse.json({ success: false, error: 'ID non valido' }, { status: 400 });

  try {
    await odoo.connect();

    const projects = await odoo.execute('erpv6.tracking.relation', 'search_read', [
      [['id', '=', id]],
      ['id', 'name', 'email_alias', 'partner_id', 'x_v6_charter', 'x_v6_emails_seen_at', 'parent_id', 'x_v6_scouting', 'funzione_progetto', 'contatto_principale_id', 'state', 'child_kind', 'x_v6_catalog_visible', 'x_v6_catalog_published_at'],
    ]);
    if (!projects || !projects.length) {
      return NextResponse.json({ success: false, error: 'Progetto non trovato' }, { status: 404 });
    }
    const project = projects[0];

    // Mark-seen
    try {
      await odoo.execute('erpv6.tracking.relation', 'write', [[id], {
        x_v6_emails_seen_at: new Date().toISOString().replace('T', ' ').slice(0, 19),
      }]);
    } catch (e: any) {
      console.error('⚠️ mark-seen fallito:', e.message);
    }

    const children = await odoo.execute('erpv6.tracking.relation', 'search_read', [
      [['parent_id', '=', id]],
      ['id', 'name', 'ruolo', 'partner_id', 'funzione_progetto', 'email_alias', 'contatto_principale_id', 'ruolo_contatto', 'state', 'stage_id', 'child_kind'],
      0, 0, 'name asc',
    ]);

    const allChildren = children || [];

    // Deal collegati: cerca tutti i deal che hanno relation_id in (id, figli)
    // 28/09/2026: arricchito con dati per kanban (progress, seller/buyer, fee)
    const dealsByRelation: Record<number, any[]> = {};
    const dealsFlat: any[] = [];
    try {
      const childIds = [id, ...allChildren.map((c: any) => c.id)];
      const deals = await odoo.execute('erpv6.deal', 'search_read', [
        [['relation_id', 'in', childIds]],
        ['id', 'name', 'state', 'revenue_model', 'schema_code',
         'relation_id', 'seller_id', 'buyer_id',
         'current_prospetto_id', 'progress_done', 'progress_total'],
      ]);

      // Lookup partner per seller/buyer
      const partnerIds = new Set<number>();
      for (const d of (deals || [])) {
        const sid = Array.isArray(d.seller_id) ? d.seller_id[0] : null;
        const bid = Array.isArray(d.buyer_id) ? d.buyer_id[0] : null;
        if (sid) partnerIds.add(sid);
        if (bid) partnerIds.add(bid);
      }
      const partnerMap: Record<number, any> = {};
      if (partnerIds.size > 0) {
        const partners = await odoo.execute('res.partner', 'search_read', [
          [['id', 'in', Array.from(partnerIds)]],
          ['id', 'name', 'is_placeholder', 'placeholder_code'],
        ]);
        for (const p of (partners || [])) partnerMap[p.id] = p;
      }

      // Fee mensile per deal dal prospetto corrente
      const feeByDeal: Record<number, number> = {};
      const prospettoIds = new Set<number>();
      for (const d of (deals || [])) {
        const pid = Array.isArray(d.current_prospetto_id) ? d.current_prospetto_id[0] : null;
        if (pid) prospettoIds.add(pid);
      }
      if (prospettoIds.size > 0) {
        const lines = await odoo.execute('erpv6.deal.prospetto.line', 'search_read', [
          [['prospetto_id', 'in', Array.from(prospettoIds)]],
          ['prospetto_id', 'monthly_base'],
        ]);
        const sumByProspetto: Record<number, number> = {};
        for (const l of (lines || [])) {
          const pid = Array.isArray(l.prospetto_id) ? l.prospetto_id[0] : null;
          if (!pid) continue;
          sumByProspetto[pid] = (sumByProspetto[pid] || 0) + (l.monthly_base || 0);
        }
        for (const d of (deals || [])) {
          const pid = Array.isArray(d.current_prospetto_id) ? d.current_prospetto_id[0] : null;
          if (pid) feeByDeal[d.id] = sumByProspetto[pid] || 0;
        }
      }

      // Arricchisci deals
      for (const d of (deals || [])) {
        const rid = Array.isArray(d.relation_id) ? d.relation_id[0] : null;
        const relName = Array.isArray(d.relation_id) ? d.relation_id[1] : null;
        if (!rid) continue;
        const sid = Array.isArray(d.seller_id) ? d.seller_id[0] : null;
        const bid = Array.isArray(d.buyer_id) ? d.buyer_id[0] : null;
        const seller = sid ? partnerMap[sid] : null;
        const buyer = bid ? partnerMap[bid] : null;

        const enriched = {
          id: d.id,
          name: d.name,
          state: d.state,
          revenueModel: d.revenue_model,
          schemaCode: d.schema_code,
          relationId: rid,
          relationName: relName,
          sellerId: sid,
          sellerName: seller?.name || null,
          sellerIsPlaceholder: seller?.is_placeholder || false,
          sellerPlaceholderCode: seller?.placeholder_code || null,
          buyerId: bid,
          buyerName: buyer?.name || null,
          buyerIsPlaceholder: buyer?.is_placeholder || false,
          buyerPlaceholderCode: buyer?.placeholder_code || null,
          progressDone: d.progress_done || 0,
          progressTotal: d.progress_total || 0,
          feeMonthlyBase: feeByDeal[d.id] || 0,
          currentProspettoId: Array.isArray(d.current_prospetto_id) ? d.current_prospetto_id[0] : null,
        };

        if (!dealsByRelation[rid]) dealsByRelation[rid] = [];
        dealsByRelation[rid].push(enriched);
        dealsFlat.push(enriched);
      }
    } catch (e: any) {
      console.error('⚠️ deal collegati fallito:', e.message);
    }

    // 28/09/2026: split squadra (dal prospetto corrente di ogni deal)
    let splitSquadra: any[] = [];
    const kpiDeal = {
      dealAttivi: 0, feeMonthly: 0, pipelineTotale: 0, raccoltaIncassi: 0,
    };
    try {
      const prospettoIds: number[] = dealsFlat
        .map((d: any) => d.currentProspettoId)
        .filter((x: any) => x != null);

      if (prospettoIds.length > 0) {
        const lines = await odoo.execute('erpv6.deal.prospetto.line', 'search_read', [
          [['prospetto_id', 'in', prospettoIds]],
          ['participant_id', 'share_pct', 'monthly_base', 'role'],
        ]);
        const splitMap: Record<number, any> = {};
        for (const l of lines || []) {
          const pid = Array.isArray(l.participant_id) ? l.participant_id[0] : null;
          if (!pid) continue;
          if (!splitMap[pid]) {
            splitMap[pid] = {
              participantId: pid,
              partnerName: Array.isArray(l.participant_id) ? l.participant_id[1] : null,
              sharePct: (l.share_pct || 0) * 100,
              monthlyBase: 0,
              tier: l.role || '',
            };
          }
          splitMap[pid].monthlyBase += l.monthly_base || 0;
        }
        splitSquadra = Object.values(splitMap).sort((a: any, b: any) =>
          b.sharePct - a.sharePct);
      }

      // KPI deal-centrici
      const activeDealIds = dealsFlat.map((d: any) => d.id);
      kpiDeal.dealAttivi = dealsFlat.filter((d: any) => d.state === 'active').length;
      kpiDeal.feeMonthly = dealsFlat.reduce((s: number, d: any) => s + (d.feeMonthlyBase || 0), 0);
      kpiDeal.pipelineTotale = dealsFlat
        .filter((d: any) => ['forecasting', 'negotiating', 'frozen', 'signing'].includes(d.state))
        .reduce((s: number, d: any) => s + (d.feeMonthlyBase || 0), 0);

      // Raccolta incassi (da tutti i settlement dei deal)
      if (activeDealIds.length > 0) {
        const setts = await odoo.execute('erpv6.deal.settlement', 'search_read', [
          [['deal_id', 'in', activeDealIds], ['state', '!=', 'closed']],
          ['transato_totale', 'incasso_importo'],
        ]);
        let totIncassato = 0;
        let totTransato = 0;
        for (const s of setts || []) {
          totIncassato += s.incasso_importo || 0;
          totTransato += s.transato_totale || 0;
        }
        kpiDeal.raccoltaIncassi = totTransato > 0
          ? Math.round((totIncassato / totTransato) * 100)
          : 0;
      }
    } catch (e: any) {
      console.error('⚠️ split/kpi fallito:', e.message);
    }

    // 19/09/2026: arricchisci con email partner E email contatto principale
    // (per filtro email contestuale: cerco sia info@azienda sia mario@azienda)
    const allPartnerIds = new Set<number>();
    for (const c of allChildren) {
      const pid = Array.isArray(c.partner_id) ? c.partner_id[0] : null;
      const cid = Array.isArray(c.contatto_principale_id) ? c.contatto_principale_id[0] : null;
      if (pid) allPartnerIds.add(pid);
      if (cid) allPartnerIds.add(cid);
    }
    const partnerIdArr = Array.from(allPartnerIds);
    if (partnerIdArr.length) {
      const partnerEmails = await odoo.execute('res.partner', 'search_read', [
        [['id', 'in', partnerIdArr]],
        ['id', 'email', 'is_company'],
      ]);
      const emailMap: Record<number, { email: string | null; isCompany: boolean }> = {};
      for (const p of partnerEmails || []) emailMap[p.id] = { email: p.email || null, isCompany: !!p.is_company };
      for (const c of allChildren) {
        const pid = Array.isArray(c.partner_id) ? c.partner_id[0] : null;
        const cid = Array.isArray(c.contatto_principale_id) ? c.contatto_principale_id[0] : null;
        c._partner_email = pid ? (emailMap[pid]?.email || null) : null;
        c._partner_is_company = pid ? (emailMap[pid]?.isCompany || false) : false;
        c._contatto_email = cid ? (emailMap[cid]?.email || null) : null;
      }
    }
    // Nuovo modello: parti = figli NON target (committente, consulente, ecc.)
    // target = figli funzione_progetto='target' (vanno nel kanban, non in Persone/Parti)
    const parts = allChildren.filter((c: any) => c.funzione_progetto !== 'target');
    const targets = allChildren.filter((c: any) => c.funzione_progetto === 'target');

    const relationIds = [id, ...allChildren.map((c: any) => c.id)];
    const emails = await odoo.execute('erpv6.project.email.log', 'search_read', [
      [['relation_id', 'in', relationIds]],
      ['id', 'name', 'sender_email', 'recipient_emails', 'cc_emails', 'match_status', 'direction', 'create_date'],
      0, 100, 'create_date desc',
    ]);

    // 02/10/2026 (C2-rd-prog): risolvi utente da JWT per is_read per-utente
    let userId: number | null = null;
    try {
      const authHeader = request.headers.get('authorization');
      if (authHeader) {
        const me = await callOdooAPI('/api/v1/auth/me', {
          method: 'GET',
          headers: { Authorization: authHeader },
        });
        userId = me?.data?.user?.id ?? me?.user?.id ?? null;
      }
    } catch (e: any) {
      console.error('me lookup fallito:', e.message);
    }

    // read.state map per l'utente corrente
    const readMap: Record<number, string> = {};
    if (userId && emails && emails.length) {
      try {
        const emailIds = emails.map((e: any) => e.id);
        const states = await odoo.execute('erpv6.email.read.state', 'search_read', [
          [['project_email_id', 'in', emailIds], ['user_id', '=', userId]],
          ['project_email_id', 'read_at'],
        ]);
        for (const s of states || []) {
          const eid = Array.isArray(s.project_email_id) ? s.project_email_id[0] : s.project_email_id;
          if (eid) readMap[eid] = s.read_at;
        }
      } catch (e: any) {
        console.error('read.state lookup fallito:', e.message);
      }
    }

    let charter = null;
    try { charter = project.x_v6_charter ? JSON.parse(project.x_v6_charter) : null; } catch { charter = null; }

    let relationScouting = null;
    try { relationScouting = project.x_v6_scouting ? JSON.parse(project.x_v6_scouting) : null; } catch { relationScouting = null; }

    // 18/09/2026 (Denis): verifica sincrona della pipeline per evitare il flash
    // "pagina standard -> kanban" sui sotto-progetti.
    // 19/09/2026: i target hanno contatto_principale_id (persona fisica).
    // Va esposto nella lista "partners" come persona, per poterlo chiamare/mailare.
    const targetContacts: any[] = [];
    for (const t of targets) {
      const cid = Array.isArray(t.contatto_principale_id) ? t.contatto_principale_id[0] : null;
      if (cid) {
        targetContacts.push({
          id: cid,
          name: Array.isArray(t.contatto_principale_id) ? t.contatto_principale_id[1] : '',
          ruolo: t.ruolo_contatto || null,
          funzione_progetto: 'referente_tecnico',
          partnerId: cid,
          partnerName: Array.isArray(t.contatto_principale_id) ? t.contatto_principale_id[1] : '',
          partnerEmail: null,
          contattoId: null,
          contattoName: null,
          ruoloContatto: t.ruolo_contatto || null,
          state: 'attivo',
          _fromTarget: t.id,
          _fromTargetId: t.id,
          _fromTargetName: t.name || (Array.isArray(t.partner_id) ? t.partner_id[1] : 'target'),
          _fromTargetPartnerName: Array.isArray(t.partner_id) ? t.partner_id[1] : null,
        });
      }
    }
    // risolvi email di questi contatti in un colpo
    if (targetContacts.length) {
      const contactIds = targetContacts.map((c) => c.id);
      const contactEmails = await odoo.execute('res.partner', 'search_read', [
        [['id', 'in', contactIds]],
        ['id', 'name', 'email', 'phone'],
      ]);
      const emailMap: Record<number, { name: string; email: string | null; phone: string | null }> = {};
      for (const p of contactEmails || []) {
        emailMap[p.id] = { name: p.name || '', email: p.email || null, phone: p.phone || null };
      }
      for (const c of targetContacts) {
        const info = emailMap[c.id];
        if (info) {
          c.partnerEmail = info.email;
          c.contattoEmail = info.email;
          c.partnerPhone = info.phone;
          // Fix: sostituisci il display_name composto col name puro
          c.partnerName = info.name || c.partnerName;
          c.name = info.name || c.name;
        }
      }
    }

    // 28/09/2026: breadcrumb — catena parent → questo nodo
    const breadcrumb: { id: number; name: string; url: string }[] = [];
    try {
      let currentId = id;
      const path: any[] = [];
      // Max 5 livelli per sicurezza
      for (let i = 0; i < 5 && currentId; i++) {
        const rel = await odoo.execute('erpv6.tracking.relation', 'search_read', [
          [['id', '=', currentId]],
          ['id', 'name', 'parent_id'],
        ]);
        if (!rel || rel.length === 0) break;
        const r = rel[0];
        path.unshift({
          id: r.id,
          name: r.name,
          url: `/admin/partner-projects/${r.id}`,
        });
        const pid = Array.isArray(r.parent_id) ? r.parent_id[0] : null;
        currentId = pid;
      }
      breadcrumb.push(...path);
    } catch (e: any) {
      console.error('breadcrumb fallito:', e.message);
    }

    // hasPipelineBoard = questo nodo ha figli con funzione_progetto='target'
    // (in tal caso è un "progetto root con pipeline" → dashboard kanban)
    const hasPipelineBoard = targets.length > 0;

    // 28/09/2026: se questo nodo è figlio progetto (child_kind='progetto'),
    // ritorna il deal collegato con progress per Deal Command Center
    let dealCollegato: any = null;
    if (project.child_kind === 'progetto') {
      try {
        const deals = await odoo.execute('erpv6.deal', 'search_read', [
          [['relation_id', '=', id]],
          ['id', 'name', 'state', 'revenue_model', 'schema_code',
           'seller_id', 'buyer_id', 'progress_done', 'progress_total',
           'next_step_id', 'current_prospetto_id'],
        ]);
        if (deals && deals.length > 0) {
          const d = deals[0];
          const sellerId = Array.isArray(d.seller_id) ? d.seller_id[0] : null;
          const buyerId = Array.isArray(d.buyer_id) ? d.buyer_id[0] : null;
          const pids = [sellerId, buyerId].filter(x => x != null);
          const partnerMap: Record<number, any> = {};
          if (pids.length > 0) {
            const partners = await odoo.execute('res.partner', 'search_read', [
              [['id', 'in', pids]],
              ['id', 'name', 'is_placeholder', 'placeholder_code'],
            ]);
            for (const p of partners || []) partnerMap[p.id] = p;
          }
          const seller = sellerId ? partnerMap[sellerId] : null;
          const buyer = buyerId ? partnerMap[buyerId] : null;
          const nextStepId = Array.isArray(d.next_step_id) ? d.next_step_id[0] : null;
          const nextStepCode = Array.isArray(d.next_step_id) ? d.next_step_id[1] : null;
          dealCollegato = {
            id: d.id,
            name: d.name,
            state: d.state,
            revenueModel: d.revenue_model,
            schemaCode: d.schema_code,
            sellerName: seller?.is_placeholder ? seller.placeholder_code : seller?.name,
            sellerIsPlaceholder: seller?.is_placeholder || false,
            buyerName: buyer?.is_placeholder ? buyer.placeholder_code : buyer?.name,
            buyerIsPlaceholder: buyer?.is_placeholder || false,
            progressDone: d.progress_done || 0,
            progressTotal: d.progress_total || 0,
            nextStepId,
            nextStepLabel: nextStepCode || null,
          };
        }
      } catch (e: any) {
        console.error('deal collegato fallito:', e.message);
      }
    }

    return NextResponse.json({
      success: true,
      project: {
        id: project.id,
        name: project.name,
        emailAlias: project.email_alias ? `${project.email_alias}@v6sviluppoimpresa.it` : null,
        x_v6_emails_seen_at: project.x_v6_emails_seen_at || null,
        catalogVisible: !!project.x_v6_catalog_visible,
        catalogPublishedAt: project.x_v6_catalog_published_at || null,
        charter,
        relationScouting,
        funzione_progetto: project.funzione_progetto || null,
        contatto_principale_id: Array.isArray(project.contatto_principale_id) ? project.contatto_principale_id[0] : null,
        state: project.state || 'attivo',
        hasPipelineBoard,
        parent_id: Array.isArray(project.parent_id) ? project.parent_id[0] : null,
        childKind: project.child_kind || null,
      },
      dealCollegato: dealCollegato,
      breadcrumb: breadcrumb,
      partners: [...parts, ...targetContacts].map((c: any) => ({
        id: c.id,
        name: c.name,
        ruolo: c.ruolo || null,
        funzione_progetto: c.funzione_progetto || null,
        partnerId: Array.isArray(c.partner_id) ? c.partner_id[0] : null,
        partnerName: Array.isArray(c.partner_id) ? c.partner_id[1] : null,
        partnerEmail: c._partner_email || null,
        partnerIsCompany: c._partner_is_company || false,
        contattoEmail: c._contatto_email || null,
        contattoId: Array.isArray(c.contatto_principale_id) ? c.contatto_principale_id[0] : null,
        contattoName: Array.isArray(c.contatto_principale_id) ? c.contatto_principale_id[1] : null,
        ruoloContatto: c.ruolo_contatto || null,
        state: c.state || 'attivo',
        fromTargetId: c._fromTargetId || null,
        fromTargetName: c._fromTargetName || null,
        fromTargetPartnerName: c._fromTargetPartnerName || null,
      })),
      targets: targets.map((c: any) => ({
        id: c.id,
        name: c.name,
        partnerName: Array.isArray(c.partner_id) ? c.partner_id[1] : null,
        partnerEmail: c._partner_email || null,
        contattoName: Array.isArray(c.contatto_principale_id) ? c.contatto_principale_id[1] : null,
        contattoEmail: c._contatto_email || null,
        stageId: Array.isArray(c.stage_id) ? c.stage_id[0] : null,
        state: c.state || 'attivo',
      })),
      childProjects: allChildren
        .filter((c: any) => c.child_kind === 'progetto')
        .map((c: any) => ({
          id: c.id,
          name: c.name,
          state: c.state || 'attivo',
          partnerName: Array.isArray(c.partner_id) ? c.partner_id[1] : null,
          deals: dealsByRelation[c.id] || [],
        })),
      deals: dealsByRelation[id] || [],
      dealsFlat: dealsFlat,
      splitSquadra: splitSquadra,
      kpiDeal: kpiDeal,
      emails: (emails || []).map((e: any) => ({
        id: e.id,
        subject: e.name,
        senderEmail: e.sender_email || '',
        recipientEmails: e.recipient_emails || '',
        ccEmails: e.cc_emails || '',
        matchStatus: e.match_status,
        direction: e.direction || 'ricevuta',
        date: e.create_date,
        // 02/10/2026 (C2-rd-prog): letto per-utente via read.state
        is_read: !!readMap[e.id],
        read_at: readMap[e.id] || null,
      })),
      // 02/10/2026 (C2-rd-prog): conteggio non-lette per il badge
      unreadCount: (emails || []).filter(
        (e: any) => (e.direction || 'ricevuta') === 'ricevuta' && !readMap[e.id]
      ).length,
    });
  } catch (error: any) {
    console.error('❌ Errore /api/admin/partner-projects/[id]:', error.message);
    return NextResponse.json({ success: false, error: error.message || 'Errore di connessione a Odoo' }, { status: 503 });
  }
}

// PATCH: aggiorna charter e/o settings (owner, access, child_kind default).
export async function PATCH(request: Request, { params }: { params: { id: string } }) {
  const id = parseInt(params.id, 10);
  if (!id) return NextResponse.json({ success: false, error: 'ID non valido' }, { status: 400 });

  try {
    const body = await request.json();
    const { charter, settings, scouting } = body as { charter?: any; settings?: any; scouting?: any };

    await odoo.connect();
    const writeVals: any = {};

    // --- charter (con versioning) ---
    if (charter && typeof charter === 'object') {
      // 19/09/2026: kpiTargets arriva come campo separato, va incorporato nel data
      const charterData = { ...((charter as any).data || {}) };
      if ((charter as any).kpiTargets) {
        charterData.kpiTargets = (charter as any).kpiTargets;
      }
      if ((charter as any).baseCompenso) {
        charterData.baseCompenso = (charter as any).baseCompenso;
      }
      const payload = {
        version: (charter as any).version || 1,
        updatedAt: new Date().toISOString(),
        history: (charter as any).history || [],
        data: charterData,
      };
      const existing = await odoo.execute('erpv6.tracking.relation', 'search_read', [
        [['id', '=', id]], ['x_v6_charter'],
      ]);
      if (existing && existing[0]?.x_v6_charter) {
        try {
          const prev = JSON.parse(existing[0].x_v6_charter);
          if (prev?.version) {
            payload.version = prev.version + 1;
            payload.history = [
              ...(prev.history || []),
              { version: prev.version, updatedAt: prev.updatedAt, data: prev.data },
            ];
          }
        } catch { /* charter precedente corrotto: ripartiamo da v1 */ }
      }
      writeVals.x_v6_charter = JSON.stringify(payload);
    }

    // --- settings (owner, access, kind) ---
    if (settings && typeof settings === 'object') {
      if ('owner_user_id' in settings) writeVals.owner_user_id = settings.owner_user_id || false;
      if ('access_user_ids' in settings && Array.isArray(settings.access_user_ids)) {
        writeVals.access_user_ids = [[6, 0, settings.access_user_ids]];
      }
      if ('child_kind' in settings && settings.child_kind) {
        writeVals.child_kind = settings.child_kind;
      }
    }

    // --- scouting relazione (18/09/2026) ---
    // JSON versionato: aggiunge/aggiorna x_v6_scouting con version bump e provenance
    if (scouting && typeof scouting === 'object') {
      const existingScouting = await odoo.execute('erpv6.tracking.relation', 'read', [[id], ['x_v6_scouting']]);
      let prev: any = null;
      try {
        const raw = existingScouting?.[0]?.x_v6_scouting;
        prev = raw ? JSON.parse(raw) : null;
      } catch { prev = null; }

      const payload = {
        schemaVersion: scouting.schemaVersion || prev?.schemaVersion || 1,
        version: (prev?.version || 0) + 1,
        savedAt: new Date().toISOString(),
        data: scouting.data || scouting,
        history: prev?.history || [],
      };
      if (prev?.data) {
        payload.history = [
          ...(prev.history || []),
          { version: prev.version, savedAt: prev.savedAt, data: prev.data },
        ];
      }
      writeVals.x_v6_scouting = JSON.stringify(payload);
    }

    if (Object.keys(writeVals).length === 0) {
      return NextResponse.json({ success: false, error: 'Nessun campo da aggiornare' }, { status: 400 });
    }

    await odoo.execute('erpv6.tracking.relation', 'write', [[id], writeVals]);
    return NextResponse.json({ success: true });
  } catch (error: any) {
    console.error('❌ Errore PATCH:', error.message);
    return NextResponse.json({ success: false, error: error.message }, { status: 503 });
  }
}
