#!/usr/bin/env bash
# macOS/Linux equivalent of setup-local.ps1. Installs nothing system-wide.
# PostgreSQL 18.6 is built from the official, checksum-pinned source archive into .tooling/postgresql/pgsql.
set -euo pipefail
DATABASE_PORT="${1:-55432}"
PROJECT_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$PROJECT_ROOT"
TOOLING="$PROJECT_ROOT/.tooling"
PG_ROOT="$TOOLING/postgresql/pgsql"
PG_BIN="$PG_ROOT/bin"
ARCHIVE="$TOOLING/postgresql-source.tar.bz2"
ARCHIVE_HASH='555610c24d53e4316da5b7d3fc25c279d96856d5e0e23ee308c328c5fa881d9f'
ARCHIVE_URL='https://ftp.postgresql.org/pub/source/v18.6/postgresql-18.6.tar.bz2'
mkdir -p "$TOOLING"

if [ ! -x "$PG_BIN/postgres" ]; then
  if [ ! -f "$ARCHIVE" ]; then
    curl --fail --location --silent --show-error "$ARCHIVE_URL" --output "$ARCHIVE"
  fi
  actual="$(shasum -a 256 "$ARCHIVE" | cut -d' ' -f1)"
  [ "$actual" = "$ARCHIVE_HASH" ] || { echo 'PostgreSQL archive does not match the pinned checksum.' >&2; exit 1; }
  build="$TOOLING/postgresql-build"
  rm -rf "$build"; mkdir -p "$build"
  tar -xjf "$ARCHIVE" -C "$build" --strip-components=1
  jobs="$(sysctl -n hw.ncpu 2>/dev/null || nproc 2>/dev/null || echo 2)"
  ( cd "$build" && ./configure --prefix="$PG_ROOT" --without-icu --without-readline --without-zlib --disable-nls >"$TOOLING/postgres-build.log" 2>&1 \
      && make -j"$jobs" >>"$TOOLING/postgres-build.log" 2>&1 && make install >>"$TOOLING/postgres-build.log" 2>&1 ) \
    || { echo 'PostgreSQL build failed; see .tooling/postgres-build.log.' >&2; exit 1; }
  rm -rf "$build"
fi

SETTINGS="$TOOLING/local-development.json"
new_secret() { head -c 32 /dev/urandom | base64 | tr -d '=\n' | tr '+/' '-_'; }
if [ ! -f "$SETTINGS" ]; then
  umask 077
  admin_password="Local!$(new_secret)"; owner_password="$(new_secret)"; database_password="$(new_secret)"
  cat >"$SETTINGS" <<JSON
{
  "adminEmail": "admin@skinshop.local",
  "adminPassword": "$admin_password",
  "ownerPassword": "$owner_password",
  "databasePassword": "$database_password",
  "databasePort": $DATABASE_PORT,
  "databaseName": "skinshop",
  "databaseUser": "skinshop_app",
  "postgresVersion": "18.6"
}
JSON
fi
json_get() { node -e 'const s=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));process.stdout.write(String(s[process.argv[2]]))' "$SETTINGS" "$1"; }
PORT="$(json_get databasePort)"
OWNER_PASSWORD="$(json_get ownerPassword)"
APP_PASSWORD="$(json_get databasePassword)"
DATA="$TOOLING/postgres-data"
PWFILE="$TOOLING/database-owner-password.txt"
( umask 077; printf '%s' "$OWNER_PASSWORD" >"$PWFILE" )
if [ ! -f "$DATA/PG_VERSION" ]; then
  "$PG_BIN/initdb" -D "$DATA" -U skinshop_owner --auth=scram-sha-256 --pwfile="$PWFILE" --encoding=UTF8 --locale=C >/dev/null
fi
if ! "$PG_BIN/pg_isready" -h 127.0.0.1 -p "$PORT" -q; then
  "$PG_BIN/pg_ctl" -D "$DATA" -l "$TOOLING/postgres.stderr.log" -w -t 30 -o "-h 127.0.0.1 -p $PORT -k $TOOLING" start >/dev/null \
    || { echo 'Local PostgreSQL failed to start; inspect .tooling/postgres.stderr.log.' >&2; exit 1; }
fi
export PGPASSWORD="$OWNER_PASSWORD"
psql_owner() { "$PG_BIN/psql" -h 127.0.0.1 -p "$PORT" -U skinshop_owner -d postgres "$@"; }
role_exists="$(psql_owner -tAc "SELECT 1 FROM pg_roles WHERE rolname='skinshop_app'")" || { echo 'Local database authentication failed.' >&2; exit 1; }
if [ "$role_exists" != "1" ]; then
  echo "CREATE ROLE skinshop_app LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE PASSWORD '$APP_PASSWORD';" | psql_owner -v ON_ERROR_STOP=1 -q
fi
db_exists="$(psql_owner -tAc "SELECT 1 FROM pg_database WHERE datname='skinshop'")"
if [ "$db_exists" != "1" ]; then
  "$PG_BIN/createdb" -h 127.0.0.1 -p "$PORT" -U skinshop_owner -O skinshop_app skinshop
fi
unset PGPASSWORD
echo 'Local PostgreSQL is ready on loopback. Admin access details are in .tooling/local-development.json (ignored by source control).'
