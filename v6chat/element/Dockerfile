# syntax=docker.io/docker/dockerfile:1
FROM vectorim/element-web:v1.12.36

# L'immagine base e' unprivileged (USER nginx): niente chmod a build time e
# niente scrittura in /app a runtime. La config viene servita da
# /tmp/element-web-config (meccanismo nativo dell'immagine) e la porta si
# allinea a $PORT di Render tramite gli script in /docker-entrypoint.d/.
# Il template sta in /etc: Render monta un tmpfs su /tmp che nasconde i file
# dell'immagine copiati in quella directory.
COPY --chmod=0755 v6chat/element/docker-entrypoint.d/15-v6chat-port.sh /docker-entrypoint.d/15-v6chat-port.sh
COPY --chmod=0755 v6chat/element/docker-entrypoint.d/20-v6chat-config.sh /docker-entrypoint.d/20-v6chat-config.sh
COPY v6chat/element/config.template.json /etc/v6chat-config.template.json
