import json

from odoo import api, fields, models

from .liquidazione import SPLIT_IMPORTO_KEYS


class Erpv6Referral(models.Model):
    _inherit = 'erpv6.referral'

    riga_liquidazione_ids = fields.One2many(
        'erpv6.agent.liquidazione.riga', 'referral_id', string='Righe liquidazione')

    def _get_split_base_for_partner(self, partner):
        self.ensure_one()
        if not partner or not self.relation_id:
            return 0.0
        raw = self.relation_id.x_v6_revenue_split
        if not raw:
            return 0.0
        try:
            payload = json.loads(raw)
        except (ValueError, TypeError):
            return 0.0
        for beneficiario in payload.get('beneficiari') or []:
            if beneficiario.get('res_partner_id') != partner.id:
                continue
            for key in SPLIT_IMPORTO_KEYS:
                value = beneficiario.get(key)
                if value is not None:
                    try:
                        return float(value)
                    except (TypeError, ValueError):
                        continue
        return 0.0


class Erpv6AgentCommercial(models.Model):
    _inherit = 'erpv6.agent.commercial'

    liquidazione_ids = fields.One2many(
        'erpv6.agent.liquidazione', 'agent_id', string='Liquidazioni')
    liquidazione_count = fields.Integer(compute='_compute_liquidazione_count')
    fee_da_liquidare = fields.Monetary(
        compute='_compute_fee_da_liquidare', string='Fee da liquidare')
    currency_id = fields.Many2one(related='liquidazione_ids.currency_id')

    @api.depends('liquidazione_ids')
    def _compute_liquidazione_count(self):
        for agent in self:
            agent.liquidazione_count = len(agent.liquidazione_ids)

    def _compute_fee_da_liquidare(self):
        for agent in self:
            referrals = self.env['erpv6.referral'].search([
                ('agent_id', '=', agent.id),
                ('state', '=', 'chiuso_ok'),
                ('relation_id.revenue_split_state', '=', 'approvato'),
                ('riga_liquidazione_ids', '=', False),
            ])
            total = 0.0
            for referral in referrals:
                total += referral._get_split_base_for_partner(agent.partner_id) \
                    * referral.commissione_pct / 100.0
            agent.fee_da_liquidare = total

    def action_view_liquidazioni(self):
        self.ensure_one()
        return {
            'type': 'ir.actions.act_window',
            'name': 'Liquidazioni',
            'res_model': 'erpv6.agent.liquidazione',
            'view_mode': 'list,form',
            'domain': [('agent_id', '=', self.id)],
        }
