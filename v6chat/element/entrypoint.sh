#!/bin/sh
set -e

: "${V6CHAT_HOMESERVER_URL:?V6CHAT_HOMESERVER_URL non impostata}"
: "${V6CHAT_SERVER_NAME:?V6CHAT_SERVER_NAME non impostata}"

sed \
  -e "s|__HOMESERVER_URL__|${V6CHAT_HOMESERVER_URL}|g" \
  -e "s|__SERVER_NAME__|${V6CHAT_SERVER_NAME}|g" \
  /config.template.json > /app/config.json

exec nginx -g "daemon off;"
