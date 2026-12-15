# Network status service for chsmesh.org (see docs/status.md).
# Same base image, pinned by digest, as services/submissions. To update:
#   docker pull node:22-alpine && docker image inspect --format '{{index .RepoDigests 0}}' node:22-alpine
FROM node:22-alpine@sha256:1314fb30ec37592d5845e5a160d522c0e680972aa534549940b8d73bde88481a

WORKDIR /app
COPY package.json server.mjs mqtt.mjs mesh.mjs store.mjs hardware.mjs locations.mjs infrastructure.json site-locations.json ./

# Rolling state is saved here; mount a volume to keep history across restarts.
# Owned by the unprivileged `node` user (uid 1000) so a fresh named volume
# inherits writable ownership.
RUN mkdir -p /data && chown node:node /data
VOLUME /data

ENV NODE_ENV=production \
    PORT=3001 \
    STATUS_DATA_DIR=/data

USER node
EXPOSE 3001

HEALTHCHECK --interval=30s --timeout=5s --retries=3 \
  CMD wget -qO- http://127.0.0.1:3001/healthz || exit 1

CMD ["node", "server.mjs"]
