# Multi-stage build for chsmesh.org
#
# Both base images are pinned by multi-arch manifest digest so a rebuild can
# never silently pick up a different base image from a mutable tag. Dependabot
# proposes new digests in a pull request (.github/dependabot.yml); to refresh
# one by hand, use `docker buildx imagetools inspect node:22-slim`.
#
# Stage 1: Build the Astro site
FROM node:22-slim@sha256:bb1bfa8eeb0ecbb463fc52f1b689d147b73f53cc57ab6cf0d22eb27504e27070 AS builder

WORKDIR /app

# Copy package files, and the script that checks the install below
COPY package*.json ./
COPY scripts/check-lockfile.mjs scripts/

# `npm install --prefer-offline`, not `npm ci`, is deliberate: see commit
# ea43a3d - `npm ci` reliably OOMs in the constrained build environment, while
# `npm install` under the 512 MB heap cap below completes. Revisit this if the
# builder ever gets more memory.
#
# Unlike `npm ci`, `npm install` quietly resolves new versions when
# package.json and package-lock.json disagree. The image has no git, so keep a
# copy of the lockfile and fail the build if the install changed which
# packages it names (scripts/check-lockfile.mjs).
#
# Install devDependencies too (no --omit=dev, no NODE_ENV=production). What
# `npm run build` and `npm run build:pdf` use is in dependencies, but this
# stage is thrown away, so leaving the rest out would not shrink the image.
RUN cp package-lock.json /tmp/package-lock.json && \
    NODE_OPTIONS="--max-old-space-size=512" npm install --prefer-offline && \
    node scripts/check-lockfile.mjs /tmp/package-lock.json package-lock.json && \
    rm /tmp/package-lock.json && \
    (test -f node_modules/.bin/astro || (echo "ERROR: astro not installed" >&2 && exit 1))

# Headless Chromium for the offline PDFs (scripts/build-pdfs.mjs), plus the
# system libraries and fonts it needs. The version is whatever the pinned
# playwright-core in package.json asks for. It stays in this stage: the runtime
# image only receives dist/.
#
# `--with-deps` installs those libraries with apt. The base image lists, as a
# comment in its apt sources, the snapshot.debian.org archive it was built
# from; switch apt to that snapshot first, so the packages are fixed by the
# base image digest above and move only when the digest does. The build stops
# if the base image no longer names its snapshot. A snapshot's signatures
# expire, hence Check-Valid-Until.
RUN grep -q '^# http://snapshot\.debian\.org/' /etc/apt/sources.list.d/debian.sources && \
    sed -i -e '/^URIs: /d' -e 's|^# \(http://snapshot\.debian\.org/\)|URIs: \1|' \
      /etc/apt/sources.list.d/debian.sources && \
    printf 'Acquire::Check-Valid-Until "false";\nAcquire::Retries "5";\n' \
      > /etc/apt/apt.conf.d/99snapshot && \
    npx playwright-core install --with-deps chromium-headless-shell

# Ensure installed binaries are in PATH
ENV PATH="/app/node_modules/.bin:$PATH"

# Copy source files
COPY . .

# Public env vars for Astro build (baked into static output)
# Same-origin path the forms POST to; empty means the default /api/submit.
ARG PUBLIC_SUBMIT_BASE
# Cloudflare Turnstile site key; empty disables the widget.
ARG PUBLIC_TURNSTILE_SITE_KEY

ENV PUBLIC_SUBMIT_BASE=$PUBLIC_SUBMIT_BASE
ENV PUBLIC_TURNSTILE_SITE_KEY=$PUBLIC_TURNSTILE_SITE_KEY

# The commit being built, served as /version.json so a release can be checked
# against the commit CI passed (.github/workflows/deploy.yml). Optional: with
# no build arg, scripts/write-version.mjs reads the commit from the .git files
# that .dockerignore lets through, and stamps "unknown" if there are none.
ARG SOURCE_COMMIT=unknown
ENV SOURCE_COMMIT=$SOURCE_COMMIT

# Build the static site, then print each guide and the field handbook to
# dist/downloads/*.pdf. The pages link to those files, so a failure here must
# fail the image build rather than ship dead download links. Last, stamp the
# build with its commit.
RUN npm run build && npm run build:pdf && node scripts/write-version.mjs

# Stage 2: Serve with nginx
FROM nginx:alpine@sha256:15306c4d74667b1bc983f3683fd35331b2eceb1325c860df6905b568b3a0ebbb AS runtime

# Copy custom nginx config plus the shared security header include
COPY nginx.conf /etc/nginx/nginx.conf
COPY security-headers.conf /etc/nginx/security-headers.conf

# Copy built static files
COPY --from=builder /app/dist /usr/share/nginx/html

# Fail the build, not the container start, if the config or the substituted
# header include is malformed. Runs as root before the USER switch, and that
# is the catch: `nginx -t` creates the pid file and temp directories named in
# nginx.conf, owned by root. Left in place, the unprivileged runtime user
# cannot open /tmp/nginx.pid and nginx exits at startup. Remove them so a
# plain `docker run` (no tmpfs over /tmp) works exactly like the hardened
# read-only runs, which happen to mask the problem.
RUN nginx -t && rm -rf /tmp/nginx.pid /tmp/nginx-*

# Expose unprivileged HTTP port
EXPOSE 8080

# The same check the compose files run. 127.0.0.1, not localhost: nginx
# listens on IPv4 only and busybox wget does not fall back from ::1.
HEALTHCHECK --interval=30s --timeout=10s --start-period=10s --retries=3 \
  CMD wget -qO- http://127.0.0.1:8080/ > /dev/null || exit 1

# Run runtime container as non-root
USER nginx

# Start nginx
CMD ["nginx", "-g", "daemon off;"]
