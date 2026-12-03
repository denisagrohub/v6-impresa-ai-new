import base64
import json
import logging

import jwt
from werkzeug.exceptions import BadRequest

from odoo import http
from odoo.http import request

_logger = logging.getLogger(__name__)


def _json_response(data, status=200):
    return request.make_json_response(data, status=status)


def _error_response(message, status):
    return _json_response({'error': message}, status=status)


def _get_agent_from_request():
    auth_header = (request.httprequest.headers.get('Authorization') or '').strip()
    if not auth_header:
        raise BadRequest('Token mancante')
    for prefix in ('JWT ', 'Bearer '):
        if auth_header.startswith(prefix):
            token = auth_header[len(prefix):].strip()
            break
    else:
        token = auth_header
    secret = request.env['ir.config_parameter'].sudo().get_param('api.jwt_secret')
    if not secret:
        raise BadRequest('JWT secret non configurato')
    try:
        payload = jwt.decode(token, secret, algorithms=['HS256'])
    except jwt.PyJWTError:
        raise BadRequest('Token non valido o scaduto')
    user_id = payload.get('user_id')
    if not user_id:
        raise BadRequest('Token senza user_id')
    user = request.env['res.users'].sudo().browse(int(user_id)).exists()
    if not user or not user.active:
        raise BadRequest('Utente inesistente o disattivato')
    agent = request.env['erpv6.agent.commercial'].sudo().search(
        [('partner_id', '=', user.partner_id.id)], limit=1)
    if not agent or agent.stato != 'attivo':
        raise BadRequest('Nessun agente attivo collegato a questo utente')
    return agent


class AgentPortalApi(http.Controller):

    @http.route('/api/v1/agente/me', type='http', auth='none', methods=['GET'], csrf=False)
    def agente_me(self, **kwargs):
        try:
            agent = _get_agent_from_request()
        except BadRequest as e:
            return _error_response(str(e), 401)
        return _json_response({
            'codice': agent.codice,
            'nome': agent.partner_id.name,
            'zona': agent.zona,
            'stato': agent.stato,
            'commissione_pct': agent.commissione_pct,
            'referral_count': agent.referral_count,
            'fee_da_liquidare': float(agent.fee_da_liquidare),
        })

    @http.route('/api/v1/agente/referrals', type='http', auth='none', methods=['GET'], csrf=False)
    def agente_referrals(self, **kwargs):
        try:
            agent = _get_agent_from_request()
        except BadRequest as e:
            return _error_response(str(e), 401)
        referrals = request.env['erpv6.referral'].sudo().search([
            ('agent_id', '=', agent.id),
        ], order='create_date desc', limit=100)
        return _json_response({
            'referrals': [{
                'id': r.id,
                'nome': r.contatto_segnalato_nome,
                'progetto': r.relation_id.name,
                'commissione_pct': r.commissione_pct,
                'stato': r.state,
            } for r in referrals],
        })

    @http.route('/api/v1/agente/liquidazioni', type='http', auth='none', methods=['GET'], csrf=False)
    def agente_liquidazioni(self, **kwargs):
        try:
            agent = _get_agent_from_request()
        except BadRequest as e:
            return _error_response(str(e), 401)
        liquidazioni = request.env['erpv6.agent.liquidazione'].sudo().search([
            ('agent_id', '=', agent.id),
        ], order='date_to desc')
        return _json_response({
            'liquidazioni': [{
                'id': l.id,
                'periodo': l.periodo,
                'totale': float(l.importo_totale),
                'stato': l.stato,
                'pdf_disponibile': bool(l.documento_pdf),
            } for l in liquidazioni],
        })

    @http.route('/api/v1/agente/liquidazioni/<int:liquidazione_id>/pdf',
                type='http', auth='none', methods=['GET'], csrf=False)
    def agente_liquidazione_pdf(self, liquidazione_id, **kwargs):
        try:
            agent = _get_agent_from_request()
        except BadRequest as e:
            return _error_response(str(e), 401)
        liquidazione = request.env['erpv6.agent.liquidazione'].sudo().browse(liquidazione_id).exists()
        if not liquidazione or liquidazione.agent_id != agent or not liquidazione.documento_pdf:
            return _error_response('PDF non disponibile', 404)
        pdf_bytes = base64.b64decode(liquidazione.documento_pdf)
        return request.make_response(
            pdf_bytes,
            headers=[
                ('Content-Type', 'application/pdf'),
                ('Content-Disposition',
                 f'attachment; filename="{liquidazione.documento_pdf_name or "liquidazione.pdf"}"'),
            ],
        )

    @http.route('/api/v1/agente/segnalazione', type='http', auth='none', methods=['POST'], csrf=False)
    def agente_nuova_segnalazione(self, **kwargs):
        try:
            agent = _get_agent_from_request()
        except BadRequest as e:
            return _error_response(str(e), 401)
        try:
            body = json.loads(request.httprequest.data or b'{}')
        except ValueError:
            return _error_response('JSON non valido', 400)
        relation_id = body.get('relation_id')
        nome = (body.get('nome') or '').strip()
        if not relation_id or not nome:
            return _error_response('relation_id e nome sono obbligatori', 400)
        relation = request.env['erpv6.tracking.relation'].sudo().browse(int(relation_id)).exists()
        if not relation:
            return _error_response('Progetto inesistente', 404)
        referral = request.env['erpv6.referral'].sudo().create({
            'relation_id': relation.id,
            'segnalante_partner_id': agent.partner_id.id,
            'contatto_segnalato_nome': nome,
            'contatto_segnalato_recapito': body.get('recapito'),
            'note_segnalazione': body.get('note'),
        })
        return _json_response({'id': referral.id, 'stato': referral.state}, status=201)
