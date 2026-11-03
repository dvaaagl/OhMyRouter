-- NULL follows the proxy pool, 'direct' never uses a proxy, anything else names one proxy.
-- No foreign key: backup restore order and the 'direct' value both need a plain column.
ALTER TABLE provider_accounts ADD COLUMN IF NOT EXISTS proxy_id text;
