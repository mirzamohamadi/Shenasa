FROM node:20.18.0-alpine

RUN apk add --no-cache bash curl jq ca-certificates \
  && adduser -D -h /home/termuser -s /bin/bash termuser

WORKDIR /app
COPY server.js /app/server.js
RUN chown -R termuser:termuser /app

USER termuser
EXPOSE 8085

HEALTHCHECK --interval=30s --timeout=3s \
  CMD wget -q -O /dev/null http://127.0.0.1:8085/healthz || exit 1

CMD ["node", "/app/server.js"]
