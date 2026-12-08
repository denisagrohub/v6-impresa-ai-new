#!/bin/sh
# Tavoli V6 Chat: creazione con poteri enterprise e inviti controllati.
#
# Perche' esiste: il default di Matrix lascia "invite" a livello 0, cioe'
# ANY membro di un tavolo puo' invitare chiunque (basta abbia un account).
# Per una chat aziendale non va bene: qui il creatore (l'amministratore)
# parte a 100 e invitare/kickare richiede 50 — gli agenti dentro il tavolo
# non possono portare dentro estranei. La creazione delle chat di lavoro
# dentro il tavolo resta possibile a tutti i membri (m.space.child a 0).
#
# Uso:
#   tavolo.sh crea    <homeserver> <admin_user> <admin_pass> <nome> [topic]
#                     -> crea il tavolo (spazio privato) e stampa l'ID
#   tavolo.sh chat    <homeserver> <admin_user> <admin_pass> <tavolo_id> <nome> [topic]
#                     -> crea una chat di lavoro dentro il tavolo
#   tavolo.sh invita  <homeserver> <admin_user> <admin_pass> <room_id> <@user:server> [altro...]
#                     -> invita uno o piu' utenti in un tavolo o chat
#
# Esempio:
#   tavolo.sh crea https://v6chat-synapse.onrender.com denis '***' 'Commerciale'
#   tavolo.sh invita https://v6chat-synapse.onrender.com denis '***' '!abc:server' '@marco:server'
set -e

if [ $# -lt 4 ]; then
  grep '^#' "$0" | sed 's/^# \{0,1\}//'
  exit 1
fi

HOMESERVER="$1"
ADMIN_USER="$2"
ADMIN_PASS="$3"
CMD="$4"
shift 4

# Login admin -> token (lo stesso di create_user.sh: niente jq, si parsa con sed)
TOKEN=$(curl -s -X POST "${HOMESERVER}/_matrix/client/v3/login" \
  -H 'Content-Type: application/json' \
  -d "{\"type\":\"m.login.password\",\"identifier\":{\"type\":\"m.id.user\",\"user\":\"${ADMIN_USER}\"},\"password\":\"${ADMIN_PASS}\"}" \
  | sed -n 's/.*"access_token"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p')
if [ -z "$TOKEN" ]; then
  echo "Errore: login fallito per ${ADMIN_USER}" >&2
  exit 1
fi
SERVER_NAME=$(printf '%s' "$HOMESERVER" | sed 's#https\?://##; s#/###g')
ADMIN_ID="@${ADMIN_USER}:${SERVER_NAME}"

# Escaping minimo per il JSON (virgolette e backslash)
json_escape() {
  printf '%s' "$1" | sed 's/\\/\\\\/g; s/"/\\"/g'
}

# Poteri enterprise: amministratore 100, membri 0, invitare/kickare richiede 50,
# creare/collegare chat nel tavolo e' permesso a tutti i membri (m.space.child 0).
power_override() {
  printf '{"users_default":0,"events_default":0,"state_default":50,"invite":50,"kick":50,"ban":50,"m.space.child":0,"users":{"%s":100}}' \
    "$(json_escape "$ADMIN_ID")"
}

crea_room() {
  NAME="$(json_escape "$1")"
  TOPIC="$(json_escape "${2:-}")"
  IS_SPACE="$3"
  [ -n "${2:-}" ] && TOPIC_JSON="\"topic\":\"${TOPIC}\"," || TOPIC_JSON=""
  if [ "$IS_SPACE" = "si" ]; then
    CREATION='\"creation_content\":{\"type\":\"m.space\"},'
  else
    CREATION=''
  fi
  RESP=$(curl -s -X POST "${HOMESERVER}/_matrix/client/v3/createRoom" \
    -H "Authorization: Bearer ${TOKEN}" \
    -H 'Content-Type: application/json' \
    -d "{\"name\":\"${NAME}\",${TOPIC_JSON}${CREATION}\"visibility\":\"private\",\"preset\":\"private_chat\",\"power_level_content_override\":$(power_override)}")
  ROOM_ID=$(printf '%s' "$RESP" | sed -n 's/.*"room_id"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p')
  if [ -z "$ROOM_ID" ]; then
    echo "Errore: creazione fallita ($RESP)" >&2
    exit 1
  fi
  printf '%s\n' "$ROOM_ID"
}

collega_al_tavolo() {
  TAVOLO="$1"
  ROOM="$2"
  curl -s -X PUT \
    "${HOMESERVER}/_matrix/client/v3/rooms/$(printf '%s' "$TAVOLO" | sed 's/!/%21/g; s/:/%3A/g')/state/m.space.child/$(printf '%s' "$ROOM" | sed 's/!/%21/g; s/:/%3A/g')" \
    -H "Authorization: Bearer ${TOKEN}" \
    -H 'Content-Type: application/json' \
    -d "{\"via\":[\"${SERVER_NAME}\"],\"suggested\":false}" >/dev/null
}

case "$CMD" in
  crea)
    NAME="${1:?nome del tavolo mancante}"
    TOPIC="${2:-}"
    TAVOLO_ID=$(crea_room "$NAME" "$TOPIC" si)
    echo "Tavolo creato: ${TAVOLO_ID}"
    ;;
  chat)
    TAVOLO_ID="${1:?ID del tavolo mancante}"
    NAME="${2:?nome della chat mancante}"
    TOPIC="${3:-}"
    ROOM_ID=$(crea_room "$NAME" "$TOPIC" no)
    collega_al_tavolo "$TAVOLO_ID" "$ROOM_ID"
    echo "Chat creata nel tavolo: ${ROOM_ID}"
    ;;
  invita)
    ROOM_ID="${1:?ID della room mancante}"
    shift
    if [ $# -eq 0 ]; then
      echo "Errore: nessun utente da invitare (@nome:${SERVER_NAME})" >&2
      exit 1
    fi
    for USER in "$@"; do
      USER_ID="$USER"
      case "$USER_ID" in
        @*) : ;;
        *) USER_ID="@${USER_ID}:${SERVER_NAME}" ;;
      esac
      RESP=$(curl -s -X POST \
        "${HOMESERVER}/_matrix/client/v3/rooms/$(printf '%s' "$ROOM_ID" | sed 's/!/%21/g; s/:/%3A/g')/invite" \
        -H "Authorization: Bearer ${TOKEN}" \
        -H 'Content-Type: application/json' \
        -d "{\"user_id\":\"$(json_escape "$USER_ID")\"}")
      case "$RESP" in
        *'"errcode"'*) echo "INVITO FALLITO ${USER_ID}: ${RESP}" >&2 ;;
        *) echo "Invitato: ${USER_ID}" ;;
      esac
    done
    ;;
  *)
    echo "Comando sconosciuto: ${CMD} (usa crea | chat | invita)" >&2
    exit 1
    ;;
esac
