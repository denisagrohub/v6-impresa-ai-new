#!/bin/sh
set -e

DATA_DIR=/data
SYNAPSE_UID=991
PORT="${PORT:-10000}"
SERVER_NAME="${SYNAPSE_SERVER_NAME:?SYNAPSE_SERVER_NAME non impostata}"

mkdir -p "$DATA_DIR"

if [ ! -f "$DATA_DIR/homeserver.yaml" ]; then
  REG_SECRET="${V6CHAT_REGISTRATION_SECRET:-$(openssl rand -hex 32)}"
  MACAROON=$(openssl rand -hex 32)
  FORM=$(openssl rand -hex 32)

  cat > "$DATA_DIR/homeserver.yaml" <<EOF
server_name: "${SERVER_NAME}"
public_baseurl: "https://${SERVER_NAME}/"
report_stats: false
pid_file: /data/homeserver.pid
signing_key_path: /data/signing.key
trusted_key_servers: []
suppress_key_server_warning: true
enable_registration: false
registration_shared_secret: "${REG_SECRET}"
macaroon_secret_key: "${MACAROON}"
form_secret: "${FORM}"
max_upload_size: 20M
database:
  name: sqlite3
  args:
    database: /data/homeserver.db
media_store_path: /data/media_store
uploads_path: /data/uploads
listeners:
  - port: ${PORT}
    bind_addresses:
      - 0.0.0.0
    x_forwarded: true
    type: http
    resources:
      - names:
          - client
        compress: false
EOF

  python -m synapse.app.homeserver --config-path "$DATA_DIR/homeserver.yaml" --generate-keys
  echo "V6 Chat homeserver inizializzato per ${SERVER_NAME}"
fi

RETENTION_DAYS="${V6CHAT_RETENTION_DAYS:-365}"

python - <<PYEOF
import os
import yaml

with open("${DATA_DIR}/homeserver.yaml") as f:
    config = yaml.safe_load(f)

config["listeners"][0]["port"] = int("${PORT}")

# Il registration secret puo' essere fissato da env: cosi' l'API e il bot
# usano lo stesso valore senza dover leggere il file dentro il disco.
_env_secret = os.environ.get("V6CHAT_REGISTRATION_SECRET")
if _env_secret:
    config["registration_shared_secret"] = _env_secret

# Database esterno (es. Postgres gratis di Supabase/Neon): con la env impostata
# lo stato (utenti, stanze, messaggi) sopravvive ai deploy di Render, che al
#trimenti azzerano il filesystem effimero di /data a ogni build.
_db_url = os.environ.get("SYNAPSE_DATABASE_URL") or os.environ.get("V6CHAT_DATABASE_URL")
if _db_url:
    from urllib.parse import urlsplit, unquote
    # Incollare da telefono puo' introdurre spazi o a-capo invisibili:
    # una URL non contiene mai spazi, quindi li rimuoviamo tutti.
    _db_url = "".join(_db_url.split())
    _u = urlsplit(_db_url)
    config["database"] = {
        "name": "psycopg2",
        "args": {
            "user": unquote(_u.username or "").strip(),
            "password": unquote(_u.password or "").strip(),
            "host": (_u.hostname or "").strip(),
            "port": _u.port or 5432,
            "dbname": (_u.path or "/").lstrip("/"),
            "sslmode": "require",
            "cp_min": 1,
            "cp_max": 5,
        },
        # Supabase usa collation en_US.UTF-8 (non modificabile sul piano free):
        # override del controllo di Synapse, documentato in docs/postgres.md.
        "allow_unsafe_locale": True,
    }
    _db_args = config["database"]["args"]
    print("V6 Chat DB esterno: %s@%s:%s/%s (password %d caratteri)" % (
        _db_args["user"], _db_args["host"], _db_args["port"],
        _db_args["dbname"], len(_db_args["password"])))

config["retention"] = {
    "enabled": True,
    "default_lifetime": "${RETENTION_DAYS}d",
    "allowed_lifetime_min": "7d",
    "allowed_lifetime_max": "730d",
    "purge_jobs": [
        {"longest_max_lifetime": "3d", "interval": "12h"},
        {"shortest_max_lifetime": "3d", "interval": "1d"},
    ],
}

issuer = os.environ.get("V6CHAT_OIDC_ISSUER")
if issuer:
    config["oidc_providers"] = [
        {
            "idp_id": "v6sso",
            "idp_name": "V6 SSO",
            "issuer": issuer,
            "client_id": os.environ["V6CHAT_OIDC_CLIENT_ID"],
            "client_secret": os.environ["V6CHAT_OIDC_CLIENT_SECRET"],
            "scopes": ["openid", "profile", "email"],
            "user_mapping_provider": {
                "config": {
                    "localpart_template": "{{ user.preferred_username }}",
                    "display_name_template": "{{ user.name }}",
                    "email_template": "{{ user.email }}",
                }
            },
        }
    ]
else:
    config.pop("oidc_providers", None)

with open("${DATA_DIR}/homeserver.yaml", "w") as f:
    yaml.safe_dump(config, f, default_flow_style=False)
PYEOF

chown -R "$SYNAPSE_UID:$SYNAPSE_UID" "$DATA_DIR"

exec python /start.py run
