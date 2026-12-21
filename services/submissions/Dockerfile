# Submissions service for chsmesh.org (see docs/cms-and-submissions.md).
# Base image pinned by digest like the main Dockerfile. To update:
#   docker pull node:22-alpine && docker image inspect --format '{{index .RepoDigests 0}}' node:22-alpine
FROM node:22-alpine@sha256:2dcba0c1231f6aeb65339ab6c76a46f4c1e5f697de5a48243abdcbf50edbc498

WORKDIR /app
COPY package.json server.mjs http.mjs submit.mjs github.mjs oauth.mjs discord.mjs turnstile.mjs request.mjs rate-limit.mjs specs.mjs validate.mjs content-file.mjs pull-request.mjs util.mjs images.mjs time-zone.mjs ./

ENV NODE_ENV=production \
    PORT=3000

# The stock image ships an unprivileged `node` user (uid 1000).
USER node
EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --retries=3 \
  CMD wget -qO- http://127.0.0.1:3000/healthz || exit 1

CMD ["node", "server.mjs"]
