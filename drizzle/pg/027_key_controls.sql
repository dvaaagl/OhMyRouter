ALTER TABLE api_keys ADD COLUMN IF NOT EXISTS max_ips integer CHECK (max_ips IS NULL OR max_ips > 0);
ALTER TABLE api_keys ADD COLUMN IF NOT EXISTS notice_exempt boolean NOT NULL DEFAULT false;
ALTER TABLE store_packages ADD COLUMN IF NOT EXISTS max_ips integer CHECK (max_ips IS NULL OR max_ips > 0);
ALTER TABLE store_orders ADD COLUMN IF NOT EXISTS max_ips integer;
