FROM node:20-alpine

WORKDIR /app
COPY v6chat/push-gateway/package.json ./
RUN npm install --omit=dev --no-audit --no-fund
COPY v6chat/push-gateway/server.js ./

EXPOSE 8080
CMD ["node", "server.js"]
