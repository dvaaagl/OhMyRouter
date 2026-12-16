#!/bin/bash
# Nightly database backup: keeps 14 days on this server and sends an encrypted copy to
# every Telegram admin, so the data survives losing the server.
#
# Needs in .env: TELEGRAM_BOT_TOKEN, TELEGRAM_ADMIN_IDS, POSTGRES_* and BACKUP_PASSPHRASE.
# Keep BACKUP_PASSPHRASE and APP_SECRET somewhere else too: without them a copy is useless.
set -euo pipefail

root=${OMOP_ROOT:-/opt/omop}
dir="$root/backups"
stamp=$(date +%F)
dump="$dir/omop-$stamp.dump"
umask 077
work=$(mktemp -d "$dir/.send-XXXXXX")

env_value() { sed -n "s/^$1=//p" "$root/deploy/.env" | tail -1 | tr -d '\r' | sed 's/^"\(.*\)"$/\1/'; }
token=$(env_value TELEGRAM_BOT_TOKEN)
admins=$(env_value TELEGRAM_ADMIN_IDS | tr ',' ' ')

# The URL holds the bot token, so it goes through stdin and never shows in the process list.
telegram() { local method=$1; shift; printf 'url = "https://api.telegram.org/bot%s/%s"\n' "$token" "$method" | curl -fsS --max-time 180 --retry 3 --config - "$@" >/dev/null; }
finish() {
  code=$?
  rm -rf "$work"
  if [ "$code" -ne 0 ]; then
    for id in $admins; do telegram sendMessage -d chat_id="$id" --data-urlencode "text=⚠️ Backup database $stamp GAGAL. Cek server: $root/backup.sh" || true; done
  fi
}
trap finish EXIT

cd "$root/deploy"
docker compose exec -T postgres pg_dump -U omop -d omop --format=custom > "$work/dump"
# An unreadable dump must not replace a good one.
docker compose exec -T postgres pg_restore --list < "$work/dump" >/dev/null
mv "$work/dump" "$dump"
find "$dir" -name 'omop-*.dump' -mtime +14 -delete
[ "${1:-}" = "--local" ] && exit 0

BACKUP_PASSPHRASE=$(env_value BACKUP_PASSPHRASE)
[ -n "$BACKUP_PASSPHRASE" ] || { echo "BACKUP_PASSPHRASE is not set" >&2; exit 1; }
export BACKUP_PASSPHRASE
name="omop-$stamp.dump.enc"
openssl enc -aes-256-cbc -pbkdf2 -iter 600000 -salt -pass env:BACKUP_PASSPHRASE -in "$dump" -out "$work/$name"
sum=$(sha256sum "$work/$name" | cut -d' ' -f1)
# Telegram bots may send at most 50 MB per file.
if [ "$(stat -c %s "$work/$name")" -gt 47185920 ]; then
  split -b 45M -d -a 2 "$work/$name" "$work/$name.part"
  rm "$work/$name"
fi
total=$(find "$work" -type f | wc -l)
n=0
for file in "$work"/*; do
  n=$((n + 1))
  for id in $admins; do
    telegram sendDocument -F chat_id="$id" -F "document=@$file" -F disable_notification=true \
      -F "caption=🔐 Backup database $stamp ($n/$total), terenkripsi
SHA-256: $sum"
  done
done
echo "backup $stamp sent ($total file)"
