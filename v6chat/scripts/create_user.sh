#!/bin/sh
set -e

if [ $# -lt 4 ]; then
  echo "Uso: $0 <homeserver_url> <shared_secret> <username> <password> [admin]"
  echo "Esempio: $0 https://v6chat-synapse.onrender.com <secret> tony password123 admin"
  exit 1
fi

HOMESERVER="$1"
SECRET="$2"
USERNAME="$3"
PASSWORD="$4"
IS_ADMIN="${5:-notadmin}"

case "$IS_ADMIN" in
  admin) ADMIN_VALUE="true" ;;
  *) ADMIN_VALUE="false" ;;
esac

NONCE=$(curl -s "${HOMESERVER}/_synapse/admin/v1/register" | sed -n 's/.*"nonce"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p')

if [ -z "$NONCE" ]; then
  echo "Errore: nonce non ottenuto dal homeserver" >&2
  exit 1
fi

MAC=$(printf '%s\x00%s\x00%s\x00%s' "$NONCE" "$USERNAME" "$PASSWORD" "$ADMIN_VALUE" \
  | openssl dgst -sha256 -hmac "$SECRET" -hex | sed 's/^.*= //')

curl -s -X POST "${HOMESERVER}/_synapse/admin/v1/register" \
  -H "Content-Type: application/json" \
  -d "{\"nonce\": \"${NONCE}\", \"username\": \"${USERNAME}\", \"password\": \"${PASSWORD}\", \"admin\": ${ADMIN_VALUE}, \"mac\": \"${MAC}\"}"
echo
