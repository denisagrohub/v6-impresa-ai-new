from odoo import api, fields, models, _
from odoo.exceptions import UserError


class Erpv6AgentCommercial(models.Model):
    _name = 'erpv6.agent.commercial'
    _description = 'Agente commerciale (verticale V6 Agenti)'
    _inherit = ['mail.thread', 'mail.activity.mixin']
    _order = 'create_date desc'

    partner_id = fields.Many2one(
        'res.partner', string='Agente', required=True,
        ondelete='restrict', tracking=True)
    codice = fields.Char(
        string='Codice', required=True, copy=False, index=True,
        default=lambda self: self.env['ir.sequence'].next_by_code('erpv6.agent.commercial'))
    stato = fields.Selection([
        ('candidato', 'Candidato'),
        ('attivo', 'Attivo'),
        ('sospeso', 'Sospeso'),
        ('cessato', 'Cessato'),
    ], string='Stato', default='candidato', required=True, tracking=True, index=True)
    zona = fields.Char(string='Zona / ambito territoriale')
    commissione_pct = fields.Float(
        string='Commissione %', required=True, default=5.0, tracking=True)
    referral_ids = fields.One2many(
        'erpv6.referral', 'agent_id', string='Segnalazioni')
    referral_count = fields.Integer(compute='_compute_referral_count')
    portal_user_id = fields.Many2one(
        'res.users', string='Utente portale', readonly=True, copy=False, tracking=True)
    active = fields.Boolean(default=True)

    _sql_constraints = [
        ('partner_uniq', 'unique(partner_id)',
         'Questo contatto e\u0300 gia\u0300 registrato come agente commerciale.'),
    ]

    @api.depends('referral_ids')
    def _compute_referral_count(self):
        for agent in self:
            agent.referral_count = len(agent.referral_ids)

    def _get_portal_group(self):
        return self.env.ref('erpv6_agent_portal.group_agente')

    def _create_portal_user(self):
        self.ensure_one()
        if self.portal_user_id:
            return self.portal_user_id
        email = (self.partner_id.email or '').strip()
        if not email:
            raise UserError(_(
                'Il contatto agente non ha una email: serve per creare '
                'l\u2019utente del portale.'))
        existing = self.env['res.users'].with_context(active_test=False).search(
            [('login', '=ilike', email)], limit=1)
        if existing and existing.partner_id != self.partner_id:
            raise UserError(_(
                'Esiste gia\u0300 un utente con login %s collegato a un altro '
                'contatto.') % email)
        group_agent = self._get_portal_group()
        if existing:
            user = existing
        else:
            user = self.env['res.users'].create({
                'partner_id': self.partner_id.id,
                'login': email,
                'name': self.partner_id.name or email,
                'groups_id': [(6, 0, [self.env.ref('base.group_portal').id])],
            })
        if group_agent not in user.groups_id:
            user.write({'groups_id': [(4, group_agent.id)]})
        user.action_reset_password()
        self.portal_user_id = user
        self.message_post(body=_('Creato/collegato utente portale: %s') % user.login)
        return user

    def action_attiva(self):
        for agent in self:
            if agent.stato not in ('candidato', 'sospeso'):
                raise UserError(_(
                    'Solo un agente candidato o sospeso puo\u0300 essere attivato.'))
            agent._create_portal_user()
            agent.stato = 'attivo'
        return True

    def action_sospendi(self):
        for agent in self:
            if agent.stato != 'attivo':
                raise UserError(_('Solo un agente attivo puo\u0300 essere sospeso.'))
            agent.stato = 'sospeso'
        return True

    def action_cessato(self):
        group_agent = self._get_portal_group()
        for agent in self:
            if agent.stato not in ('attivo', 'sospeso'):
                raise UserError(_(
                    'Solo un agente attivo o sospeso puo\u0300 essere cessato.'))
            if agent.portal_user_id and group_agent in agent.portal_user_id.groups_id:
                agent.portal_user_id.write({
                    'groups_id': [(3, group_agent.id)]})
            agent.stato = 'cessato'
        return True

    def action_view_referrals(self):
        self.ensure_one()
        return {
            'type': 'ir.actions.act_window',
            'name': _('Segnalazioni di %s') % self.partner_id.name,
            'res_model': 'erpv6.referral',
            'view_mode': 'list,form',
            'domain': [('agent_id', '=', self.id)],
            'context': {'default_segnalante_partner_id': self.partner_id.id},
        }

    @api.ondelete(at_uninstall=False)
    def _unlink_except_active(self):
        for agent in self:
            if agent.stato in ('attivo', 'sospeso'):
                raise UserError(_(
                    'Un agente attivo o sospeso non si elimina: cessarlo prima.'))
