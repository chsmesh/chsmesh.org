#!/usr/bin/env bash
set -euo pipefail

# Host-level updater for chsmesh.org.
# Run on the Docker host (not inside a container). Fast-forwards the checkout,
# rebuilds the images from it and restarts whatever changed.

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
COMPOSE_FILE="docker-compose.server.yml"

cd "$PROJECT_ROOT"

if [[ ! -f .env ]]; then
  echo "Missing .env: copy .env.example to .env and fill it in first." >&2
  exit 1
fi

# The site's port used to be published on every interface; it now defaults
# to loopback. A host whose TLS proxy reaches it any other way would go dark
# on this update, so make the choice explicit once.
if [[ -z "${SITE_BIND:-}" ]] && ! grep -Eq '^[[:space:]]*SITE_BIND=' .env; then
  cat >&2 <<'MSG'
SITE_BIND is not set in .env.
Port 8081 is now published on 127.0.0.1 only unless SITE_BIND says otherwise.
Add one of these to .env, then rerun:
  SITE_BIND=127.0.0.1   # the TLS proxy runs on this host and connects to localhost
  SITE_BIND=0.0.0.0     # the proxy is on another machine or reaches the host over a bridge
                        # (firewall port 8081 yourself: Docker bypasses ufw/firewalld)
MSG
  exit 1
fi

if [[ "${SKIP_GIT_PULL:-}" != 1 ]]; then
  if ! git pull --ff-only; then
    echo "git pull --ff-only failed; resolve the checkout or rerun with SKIP_GIT_PULL=1." >&2
    exit 1
  fi
fi

if ! docker compose -f "$COMPOSE_FILE" build; then
  echo "Failed to build the chsmesh images." >&2
  exit 1
fi

docker compose -f "$COMPOSE_FILE" up -d --remove-orphans

echo "Deployed $(git rev-parse --short HEAD) via host-level deploy flow."
