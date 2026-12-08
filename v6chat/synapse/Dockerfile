FROM matrixdotorg/synapse:v1.166.0

COPY v6chat/synapse/start.sh /usr/local/bin/v6chat-start.sh
RUN chmod +x /usr/local/bin/v6chat-start.sh

ENTRYPOINT ["/usr/local/bin/v6chat-start.sh"]
