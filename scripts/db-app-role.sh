#!/usr/bin/env bash
# Create (or refresh) the API's least-privilege database role. Run as the schema owner after
# `pnpm db:migrate` on every deploy:
#   OWNER_DATABASE_URL=postgresql://owner@host/db APP_DB_ROLE=roundup_app APP_DB_PASSWORD=... \
#     scripts/db-app-role.sh
# Then point the API's DATABASE_URL at APP_DB_ROLE. Migrations keep using the owner.
set -euo pipefail
: "${OWNER_DATABASE_URL:?owner connection string}"
: "${APP_DB_ROLE:=roundup_app}"
: "${APP_DB_PASSWORD:?password for the runtime role}"

psql "$OWNER_DATABASE_URL" -v ON_ERROR_STOP=1 -q -o /dev/null \
  -v role="$APP_DB_ROLE" -v password="$APP_DB_PASSWORD" <<'SQL'
SELECT format('CREATE ROLE %I LOGIN PASSWORD %L', :'role', :'password')
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = :'role') \gexec
SELECT format('ALTER ROLE %I PASSWORD %L', :'role', :'password') \gexec
SELECT roundup_grant_runtime_privileges(:'role');
SQL
echo "Runtime role ${APP_DB_ROLE} is ready (no UPDATE/DELETE on audit_logs or journal_entries)."
