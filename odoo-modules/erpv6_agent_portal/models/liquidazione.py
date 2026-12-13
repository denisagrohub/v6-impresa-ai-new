import hashlib
import json
import logging

from odoo import api, fields, models, _
from odoo.exceptions import UserError, ValidationError

_logger = logging.getLogger(__name__)

SPLIT_IMPORTO_KEYS = ('importo', 'quota', 'compenso', 'importo_beneficiario')


class Erpv6AgentLiquidazione(models.Model):
    _name = 'erpv6.agent.liquidazione'
    _description = 'Liquidazione fee agente (verticale V6 Agenti)'
    _inherit = ['mail.thread', 'mail.activity.mixin']
    _order = 'date_to desc, id desc'

    agent_id = fields.Many2one(
        'erpv6.agent.commercial', string='Agente', required=True,
        ondelete='restrict', tracking=True, index=True)
    date_from = fields.Date(string='Dal', required=True)
    date_to = fields.Date(string='Al', required=True)
    periodo = fields.Char(compute='_compute_periodo', store=True)
    stato = fields.Selection([
        ('bozza', 'Bozza'),
        ('confermata', 'Confermata'),
        ('pagata', 'Pagata'),
    ], string='Stato', default='bozza', required=True, tracking=True, index=True)
    riga_ids = fields.One2many(
        'erpv6.agent.liquidazione.riga', 'liquidazione_id', string='Righe')
    riga_count = fields.Integer(compute='_compute_riga_count')
    importo_totale = fields.Monetary(
        compute='_compute_importo_totale', store=True, string='Totale fee')
    currency_id = fields.Many2one(
        'res.currency', default=lambda self: self.env.company.currency_id)
    documento_pdf = fields.Binary(string='PDF liquidazione', attachment=True, copy=False)
    documento_pdf_name = fields.Char(copy=False)
    confermata_il = fields.Datetime(readonly=True, copy=False)
    confermata_da = fields.Many2one('res.users', readonly=True, copy=False)
    contenuto_hash = fields.Char(readonly=True, copy=False)
    pagata_il = fields.Datetime(readonly=True, copy=False)
    note = fields.Text()

    _sql_constraints = [
        ('agent_period_uniq', 'unique(agent_id, date_from, date_to)',
         'Esiste gia\u0300 una liquidazione per questo agente in questo periodo.'),
    ]

    @api.depends('date_from', 'date_to')
    def _compute_periodo(self):
        for liquidazione in self:
            liquidazione.periodo = (
                f"{fields.Date.to_date(liquidazione.date_from).strftime('%d/%m/%Y')}"
                f" - {fields.Date.to_date(liquidazione.date_to).strftime('%d/%m/%Y')}"
                if liquidazione.date_from and liquidazione.date_to else '')

    @api.depends('riga_ids')
    def _compute_riga_count(self):
        for liquidazione in self:
            liquidazione.riga_count = len(liquidazione.riga_ids)

    @api.depends('riga_ids.importo')
    def _compute_importo_totale(self):
        for liquidazione in self:
            liquidazione.importo_totale = sum(
                liquidazione.mapped('riga_ids.importo'))

    @api.constrains('date_from', 'date_to')
    def _check_periodo(self):
        for liquidazione in self:
            if liquidazione.date_from and liquidazione.date_to \
                    and liquidazione.date_from > liquidazione.date_to:
                raise ValidationError(_('La data inizio supera la data fine.'))

    def _eligible_referral_domain(self):
        self.ensure_one()
        return [
            ('agent_id', '=', self.agent_id.id),
            ('state', '=', 'chiuso_ok'),
            ('relation_id.revenue_split_state', '=', 'approvato'),
            ('riga_liquidazione_ids', '=', False),
        ]

    def action_ricarica_righe(self):
        for liquidazione in self:
            if liquidazione.stato != 'bozza':
                raise UserError(_('Solo una liquidazione in bozza puo\u0300 essere aggiornata.'))
            referral_ids = self.env['erpv6.referral'].search(
                liquidazione._eligible_referral_domain())
            for referral in referral_ids:
                base = referral._get_split_base_for_partner(
                    liquidazione.agent_id.partner_id)
                self.env['erpv6.agent.liquidazione.riga'].create({
                    'liquidazione_id': liquidazione.id,
                    'referral_id': referral.id,
                    'descrizione': f"Segnalazione {referral.name or referral.id} - {referral.contatto_segnalato_nome or ''}",
                    'base_imponibile': base,
                    'percentuale': referral.commissione_pct,
                })
            if referral_ids:
                liquidazione.message_post(
                    body=_(f'Aggiunte {len(referral_ids)} righe da segnalazioni chiuse.'))
        return True

    def action_conferma(self):
        for liquidazione in self:
            if liquidazione.stato != 'bozza':
                raise UserError(_('Solo una bozza puo\u0300 essere confermata.'))
            if not liquidazione.riga_ids:
                raise UserError(_('Nessuna riga: aggiorna le righe prima di confermare.'))
            snapshot = json.dumps([{
                'referral': r.referral_id.id,
                'base': r.base_imponibile,
                'pct': r.percentuale,
                'importo': r.importo,
            } for r in liquidazione.riga_ids], sort_keys=True)
            liquidazione.write({
                'stato': 'confermata',
                'confermata_il': fields.Datetime.now(),
                'confermata_da': self.env.user.id,
                'contenuto_hash': hashlib.sha256(snapshot.encode('utf-8')).hexdigest(),
            })
            liquidazione.message_post(body=_(
                'Liquidazione confermata e congelata (hash %s).') % liquidazione.contenuto_hash)
        return True

    def action_pagata(self):
        for liquidazione in self:
            if liquidazione.stato != 'confermata':
                raise UserError(_('Solo una liquidazione confermata puo\u0300 essere pagata.'))
            liquidazione.write({
                'stato': 'pagata',
                'pagata_il': fields.Datetime.now(),
            })
        return True

    def action_genera_pdf(self):
        template = self.env['erpv6.typst.template'].search(
            [('category', '=', 'agent_liquidazione')], limit=1)
        if not template:
            raise UserError(_(
                'Nessun template typst con categoria "agent_liquidazione": '
                'crearne uno prima di generare il PDF.'))
        for liquidazione in self:
            render_data = {
                'agente': liquidazione.agent_id.partner_id.name,
                'codice': liquidazione.agent_id.codice,
                'periodo': liquidazione.periodo,
                'totale': float(liquidazione.importo_totale),
                'righe': [{
                    'descrizione': r.descrizione,
                    'base': float(r.base_imponibile),
                    'percentuale': r.percentuale,
                    'importo': float(r.importo),
                } for r in liquidazione.riga_ids],
            }
            doc = self.env['erpv6.typst.document'].create({
                'name': f'Liquidazione {liquidazione.agent_id.codice} {liquidazione.periodo}',
                'template_id': template.id,
                'res_model': liquidazione._name,
                'res_id': liquidazione.id,
                'render_data': json.dumps(render_data),
            })
            doc.action_render()
            if doc.status != 'ready':
                raise UserError(_(
                    'Generazione PDF fallita: %s') % (doc.error_message or 'errore typst'))
            liquidazione.write({
                'documento_pdf': doc.pdf_file,
                'documento_pdf_name': doc.pdf_filename,
            })
        return True

    @api.model
    def _cron_bozze_liquidazioni(self):
        today = fields.Date.context_today(self)
        date_from = today.replace(day=1)
        Agent = self.env['erpv6.agent.commercial']
        agents = Agent.search([('stato', '=', 'attivo')])
        created = 0
        for agent in agents:
            pending = self.env['erpv6.referral'].search_count(
                [('agent_id', '=', agent.id),
                 ('state', '=', 'chiuso_ok'),
                 ('relation_id.revenue_split_state', '=', 'approvato'),
                 ('riga_liquidazione_ids', '=', False)])
            if not pending:
                continue
            existing = self.search([
                ('agent_id', '=', agent.id),
                ('stato', '=', 'bozza'),
            ], limit=1)
            if existing:
                existing.action_ricarica_righe()
                continue
            liquidazione = self.create({
                'agent_id': agent.id,
                'date_from': date_from,
                'date_to': today,
            })
            liquidazione.action_ricarica_righe()
            created += 1
        _logger.info('erpv6_agent_portal cron liquidazioni: %s bozze create', created)
        return True


class Erpv6AgentLiquidazioneRiga(models.Model):
    _name = 'erpv6.agent.liquidazione.riga'
    _description = 'Riga liquidazione fee agente'
    _order = 'id'

    liquidazione_id = fields.Many2one(
        'erpv6.agent.liquidazione', required=True, ondelete='cascade', index=True)
    referral_id = fields.Many2one('erpv6.referral', string='Segnalazione', ondelete='set null')
    descrizione = fields.Char(required=True)
    base_imponibile = fields.Monetary(string='Base compenso')
    percentuale = fields.Float(string='%')
    importo = fields.Monetary(compute='_compute_importo', store=True)
    currency_id = fields.Many2one(related='liquidazione_id.currency_id')

    @api.depends('base_imponibile', 'percentuale')
    def _compute_importo(self):
        for riga in self:
            riga.importo = (riga.base_imponibile or 0.0) * (riga.percentuale or 0.0) / 100.0

    @api.constrains('referral_id')
    def _check_referral_unica(self):
        for riga in self.filtered('referral_id'):
            other = self.search([
                ('referral_id', '=', riga.referral_id.id),
                ('id', '!=', riga.id),
            ], limit=1)
            if other:
                raise ValidationError(_(
                    'La segnalazione %s e\u0300 gia\u0300 liquidata in un\u2019altra riga.')
                    % riga.referral_id.name)
