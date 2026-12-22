#!/usr/bin/env sh
# Restores an archive from a dump taken by backup.sh.
#
# Refuses to run against a database that already holds sessions unless told to
# replace them, because the common way to lose an archive is to restore an old
# copy over a working one.
set -eu

usage() {
  cat >&2 <<'USAGE'
usage: restore.sh --url <postgres-url> --dump <file> [--replace]

  --url      connection string with rights to create every object. The
             migration role, not the runtime role.
  --dump     dump file written by backup.sh. Its .sha256 sidecar is verified
             when present.
  --replace  restore over a database that already has sessions in it. Without
             this, a non-empty archive is left alone.
USAGE
  exit 2
}

url=""
dump=""
replace="no"
while [ $# -gt 0 ]; do
  case "$1" in
    --url) url="${2:-}"; shift 2 ;;
    --dump) dump="${2:-}"; shift 2 ;;
    --replace) replace="yes"; shift ;;
    -h|--help) usage ;;
    *) echo "restore.sh: unexpected argument $1" >&2; usage ;;
  esac
done

[ -n "$url" ] || { echo "restore.sh: --url is required" >&2; usage; }
[ -n "$dump" ] || { echo "restore.sh: --dump is required" >&2; usage; }
[ -f "$dump" ] || { echo "restore.sh: no such dump: $dump" >&2; exit 1; }
command -v pg_restore >/dev/null 2>&1 || { echo "restore.sh: pg_restore is not installed" >&2; exit 1; }
command -v psql >/dev/null 2>&1 || { echo "restore.sh: psql is not installed" >&2; exit 1; }

# A damaged file must fail before it touches anything, not halfway through.
if [ -f "$dump.sha256" ]; then
  if command -v sha256sum >/dev/null 2>&1; then
    actual=$(sha256sum "$dump" | awk '{print $1}')
  else
    actual=$(shasum -a 256 "$dump" | awk '{print $1}')
  fi
  expected=$(cat "$dump.sha256")
  if [ "$actual" != "$expected" ]; then
    echo "restore.sh: dump does not match its checksum; refusing to restore" >&2
    exit 1
  fi
fi

existing=$(psql "$url" -tAc "SELECT count(*) FROM sessions" 2>/dev/null || echo 0)
if [ "$existing" -gt 0 ] && [ "$replace" != "yes" ]; then
  echo "restore.sh: this database already holds $existing sessions; pass --replace to overwrite them" >&2
  exit 1
fi

# A database dump omits cluster roles. Restoring without owners or ACLs
# also leaves SECURITY DEFINER functions owned by the restoring administrator.
# Recreate their restricted owner, grants and policies in the same transaction.
# The producer emits COMMIT only after pg_restore exits successfully. A broken
# pipe or failed dump leaves an uncommitted transaction, which psql rolls back.
restored_ok=$(
  {
    cat <<'SQL'
BEGIN;
DO $roles$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'memoar_app') THEN
    CREATE ROLE memoar_app NOLOGIN;
  END IF;
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'memoar_row_id_probe') THEN
    CREATE ROLE memoar_row_id_probe NOLOGIN NOINHERIT;
  END IF;
  IF EXISTS (
    SELECT FROM pg_roles WHERE rolname IN ('memoar_row_id_probe','memoar_app')
      AND (rolsuper OR rolbypassrls OR rolcreaterole OR rolcreatedb
        OR (rolname = 'memoar_row_id_probe' AND rolcanlogin))
  ) OR pg_has_role('memoar_app', 'memoar_row_id_probe', 'MEMBER') THEN
    RAISE EXCEPTION 'unsafe Memoar role configuration';
  END IF;
END
$roles$;
GRANT memoar_row_id_probe TO CURRENT_USER WITH SET TRUE, INHERIT FALSE;
SQL
    pg_restore --file=- --no-owner --no-privileges --clean --if-exists "$dump" || exit 1
    cat <<'SQL'
GRANT USAGE ON SCHEMA public TO memoar_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO memoar_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO memoar_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO memoar_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO memoar_app;
DO $grants$
DECLARE
  probe text;
BEGIN
  EXECUTE format('GRANT CONNECT ON DATABASE %I TO memoar_app', current_database());
  GRANT USAGE, CREATE ON SCHEMA public TO memoar_row_id_probe;
  FOREACH probe IN ARRAY ARRAY['memoar_turn_ids_held_elsewhere', 'memoar_block_ids_held_elsewhere'] LOOP
    IF to_regprocedure('public.' || probe || '(uuid[],uuid,uuid)') IS NOT NULL THEN
      EXECUTE format('REVOKE ALL ON FUNCTION public.%I(uuid[],uuid,uuid) FROM PUBLIC', probe);
      EXECUTE format('GRANT EXECUTE ON FUNCTION public.%I(uuid[],uuid,uuid) TO memoar_app', probe);
      EXECUTE format('ALTER FUNCTION public.%I(uuid[],uuid,uuid) OWNER TO memoar_row_id_probe', probe);
    END IF;
  END LOOP;
  GRANT SELECT (id, "tenantId", "sessionId") ON public.turns, public.content_blocks TO memoar_row_id_probe;
  REVOKE CREATE ON SCHEMA public FROM memoar_row_id_probe;
END
$grants$;
COMMIT;
SELECT 'memoar_restore_committed';
SQL
  } | psql -X -qAt -v ON_ERROR_STOP=1 "$url" | tail -n 1
)
if [ "$restored_ok" != "memoar_restore_committed" ]; then
  echo "restore.sh: restore failed before commit" >&2
  exit 1
fi

restored=$(psql "$url" -tAc "SELECT count(*) FROM sessions")
turns=$(psql "$url" -tAc "SELECT count(*) FROM turns")
printf '{"sessions":%s,"turns":%s}\n' "$restored" "$turns"
