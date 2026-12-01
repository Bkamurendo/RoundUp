#!/usr/bin/env bash
# Encrypted database backups and the restore drill (docs/RUNBOOKS.md §4, docs/MONITORING.md).
#
#   scripts/backup.sh backup   # pg_dump → age-encrypted file (needs only the PUBLIC key)
#   scripts/backup.sh drill    # decrypt → restore into a scratch DB → integrity checks → drop
#
# backup: DATABASE_URL, BACKUP_RECIPIENT (age public key, "age1…"), BACKUP_DIR (default ./backups)
# drill:  BACKUP_FILE, BACKUP_IDENTITY_FILE (age private key; keep it off the backup host),
#         ADMIN_DATABASE_URL (a role that may CREATE DATABASE; any db on the target server),
#         KEEP=1 to keep the scratch database for inspection.
# Encryption uses age (authenticated encryption). The backup host cannot decrypt its own
# backups, so a stolen backup volume is not a data breach on its own.
set -euo pipefail
cmd="${1:-}"
need() { command -v "$1" >/dev/null || { echo "missing tool: $1" >&2; exit 2; }; }
need age

case "$cmd" in
  backup)
    need pg_dump
    : "${DATABASE_URL:?}" "${BACKUP_RECIPIENT:?age public key}"
    dir="${BACKUP_DIR:-./backups}"; mkdir -p "$dir"
    out="$dir/roundup-$(date -u +%Y%m%dT%H%M%SZ).dump.age"
    pg_dump --format=custom --no-owner --no-privileges "$DATABASE_URL" | age -r "$BACKUP_RECIPIENT" > "$out"
    sha256sum "$out" > "$out.sha256"
    echo "backup written: $out ($(du -h "$out" | cut -f1))"
    ;;

  drill)
    need pg_restore; need psql
    : "${BACKUP_FILE:?}" "${BACKUP_IDENTITY_FILE:?}" "${ADMIN_DATABASE_URL:?}"
    started=$(date +%s)
    if [ -f "$BACKUP_FILE.sha256" ]; then sha256sum --quiet -c "$BACKUP_FILE.sha256"; fi
    scratch="roundup_restore_drill_$(date -u +%Y%m%d%H%M%S)"
    psql "$ADMIN_DATABASE_URL" -v ON_ERROR_STOP=1 -qc "CREATE DATABASE \"$scratch\""
    target=$(python3 -c 'import sys,urllib.parse as u;p=u.urlsplit(sys.argv[1]);print(u.urlunsplit(p._replace(path="/"+sys.argv[2])))' "$ADMIN_DATABASE_URL" "$scratch")
    cleanup() { [ "${KEEP:-0}" = 1 ] || psql "$ADMIN_DATABASE_URL" -qc "DROP DATABASE IF EXISTS \"$scratch\" WITH (FORCE)" >/dev/null; }
    trap cleanup EXIT

    age -d -i "$BACKUP_IDENTITY_FILE" "$BACKUP_FILE" | pg_restore --no-owner --no-privileges --exit-on-error -d "$target"
    restored=$(( $(date +%s) - started ))

    q() { psql "$target" -tAc "$1"; }
    fail=0
    check() { if [ "$2" = "$3" ]; then echo "  ok    $1"; else echo "  FAIL  $1 (got $2, want $3)"; fail=1; fi; }
    echo "restore drill: $scratch (restored in ${restored}s)"
    check "every journal balances" "$(q "SELECT count(*) FROM (SELECT journal_id FROM journal_entries GROUP BY journal_id HAVING sum(amount) <> 0) x")" 0
    check "no failed migrations" "$(q "SELECT count(*) FROM _prisma_migrations WHERE finished_at IS NULL OR rolled_back_at IS NOT NULL")" 0
    check "append-only triggers present" "$(q "SELECT count(DISTINCT event_object_table) FROM information_schema.triggers WHERE event_object_table IN ('journal_entries','audit_logs')")" 2
    check "balanced-journal check present" "$(q "SELECT count(*) FROM pg_trigger WHERE NOT tgisinternal AND tgrelid = 'journal_entries'::regclass AND tgdeferrable")" 1
    echo "  info  migrations: $(q "SELECT count(*) FROM _prisma_migrations"), latest: $(q "SELECT migration_name FROM _prisma_migrations ORDER BY finished_at DESC LIMIT 1")"
    echo "  info  users: $(q "SELECT count(*) FROM users"), journal entries: $(q "SELECT count(*) FROM journal_entries"), audit entries: $(q "SELECT count(*) FROM audit_logs")"
    echo "  info  latest audit entry: $(q "SELECT coalesce(max(at)::text, 'none') FROM audit_logs") (data loss window = now minus this)"
    echo "total drill time: $(( $(date +%s) - started ))s"
    exit $fail
    ;;

  *)
    echo "usage: $0 backup|drill" >&2; exit 2 ;;
esac
