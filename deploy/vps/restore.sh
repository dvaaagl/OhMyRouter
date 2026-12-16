#!/bin/bash
# Opens a backup into a database of its own; it never touches the live one.
#
#   restore.sh <database> <omop-DATE.dump | omop-DATE.dump.enc | omop-DATE.dump.enc.part00 …>
#
# Encrypted files need BACKUP_PASSPHRASE, from the environment or deploy/.env.
set -euo pipefail

root=${OMOP_ROOT:-/opt/omop}
[ $# -ge 2 ] || { echo "usage: $0 <database> <file…>" >&2; exit 1; }
db=$1; shift
[[ $db =~ ^[a-z_][a-z0-9_]{0,40}$ ]] || { echo "invalid database name" >&2; exit 1; }
[ "$db" != omop ] || { echo "refusing to restore over the live database" >&2; exit 1; }
umask 077
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
cat "$@" > "$work/in"
if [ "$(head -c 5 "$work/in")" = PGDMP ]; then
  mv "$work/in" "$work/dump"
else
  if [ -z "${BACKUP_PASSPHRASE:-}" ]; then BACKUP_PASSPHRASE=$(sed -n 's/^BACKUP_PASSPHRASE=//p' "$root/deploy/.env" | tail -1); fi
  export BACKUP_PASSPHRASE
  openssl enc -d -aes-256-cbc -pbkdf2 -iter 600000 -pass env:BACKUP_PASSPHRASE -in "$work/in" -out "$work/dump"
fi
cd "$root/deploy"
# createdb fails when the database exists, so nothing is overwritten.
docker compose exec -T postgres createdb -U omop "$db"
docker compose exec -T postgres pg_restore -U omop -d "$db" --no-owner --exit-on-error < "$work/dump"
echo "restored into database $db"
