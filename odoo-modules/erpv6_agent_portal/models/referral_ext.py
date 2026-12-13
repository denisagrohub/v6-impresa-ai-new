from odoo import api, fields, models


class Erpv6Referral(models.Model):
    _inherit = 'erpv6.referral'

    agent_id = fields.Many2one(
        'erpv6.agent.commercial', string='Agente commerciale',
        compute='_compute_agent_id', store=True, index=True)

    @api.depends('segnalante_partner_id')
    def _compute_agent_id(self):
        for referral in self:
            referral.agent_id = self.env['erpv6.agent.commercial'].search(
                [('partner_id', '=', referral.segnalante_partner_id.id)], limit=1)
