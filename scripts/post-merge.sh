#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."

# REPLIT_ENVIRONMENT identifies the Replit platform, not this app's lifecycle:
# it can be "production" inside the development workspace.
# Require workspace markers and reject published/unknown deployment contexts.
if [[ -z "${REPL_ID:-}" || -z "${REPLIT_DEV_DOMAIN:-}" || "${NODE_ENV:-}" == "production" || -n "${REPLIT_DEPLOYMENT:-}" ]]; then
  echo "Post-merge setup requires the development environment." >&2
  exit 1
fi
: "${DATABASE_URL:?Development DATABASE_URL is required}"
pnpm install --frozen-lockfile
pnpm db:generate
# Deploy checked-in SQL, preserving CHECKs, composite FKs and partial indexes.
pnpm db:migrate:dev
