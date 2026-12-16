# VPS backup

`backup.sh` runs every night from cron. It dumps the database, keeps 14 days in
`/opt/omop/backups`, and sends an AES-256 encrypted copy to every `TELEGRAM_ADMIN_IDS` chat.
A failure is reported to the same chats. `backup.sh --local` skips Telegram (used before deploys).

Install:

```bash
install -m 700 /opt/omop/app/deploy/vps/backup.sh /opt/omop/backup.sh
install -m 700 /opt/omop/app/deploy/vps/restore.sh /opt/omop/restore.sh
grep -q '^BACKUP_PASSPHRASE=' /opt/omop/deploy/.env || echo "BACKUP_PASSPHRASE=$(openssl rand -hex 32)" >> /opt/omop/deploy/.env
```

**Store `BACKUP_PASSPHRASE` and `APP_SECRET` outside the server**, for example in a password
manager. The passphrase opens the file, and `APP_SECRET` decrypts provider accounts and API keys
inside it. Neither is ever sent to Telegram.

Restore into a new database, then switch `DATABASE_URL` to it:

```bash
/opt/omop/restore.sh omop_restored omop-2026-12-16.dump.enc
# split files: /opt/omop/restore.sh omop_restored omop-2026-12-16.dump.enc.part*
```
