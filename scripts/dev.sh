#!/usr/bin/env bash
# `pnpm dev`: start Postgres + Redis (Docker Compose if available, else native services),
# then run every app in watch mode via Turborepo.
set -euo pipefail
cd "$(dirname "$0")/.."

[ -f .env ] || cp .env.example .env

if docker info >/dev/null 2>&1 && docker compose up -d --wait postgres redis; then
  echo "Infra: Docker Compose (postgres, redis)"
else
  echo "Docker unavailable or images could not be pulled — using native services"
  bash scripts/dev-services.sh
fi

set -a
# shellcheck disable=SC1091
. ./.env
set +a
exec pnpm turbo run dev --filter='./apps/*'
