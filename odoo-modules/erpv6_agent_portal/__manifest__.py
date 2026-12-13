{
    'name': 'ERP V6 - Agent Portal (V6 Agenti)',
    'version': '18.0.1.0.0',
    'category': 'ERP V6',
    'summary': 'Verticale V6 Agenti: anagrafica agente commerciale, approvazione, isolamento dati',
    'depends': ['base', 'mail', 'portal', 'erpv6_referral'],
    'data': [
        'security/agent_security.xml',
        'security/ir.model.access.csv',
        'data/ir_sequence_data.xml',
        'data/ir_cron_data.xml',
        'views/agent_commercial_views.xml',
        'views/liquidazione_views.xml',
    ],
    'installable': True,
    'application': True,
}
