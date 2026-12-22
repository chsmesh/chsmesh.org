# Network status service for chsmesh.org (see docs/status.md).
# Same base image, pinned by digest, as services/submissions. To update:
#   docker pull node:22-alpine && docker image inspect --format '{{index .RepoDigests 0}}' node:22-alpine
FROM node:22-alpine@sha256:83d923b3c7447fd998cbada9d918d67f64efc7375a104f4ce681f0e8cd496400

WORKDIR /app
COPY package.json server.mjs mqtt.mjs mesh.mjs store.mjs traffic.mjs sanitize.mjs links.mjs summary.mjs time.mjs hardware.mjs locations.mjs types.mjs infrastructure.json site-locations.json ./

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
