-- Reseller plans: a package with reseller_slots sells a parent key that can mint that many sub-keys.
ALTER TABLE store_packages ADD COLUMN IF NOT EXISTS reseller_slots integer;
ALTER TABLE store_orders ADD COLUMN IF NOT EXISTS reseller_slots integer;
-- On a parent key: how many sub-keys it may hold at once.
ALTER TABLE store_keys ADD COLUMN IF NOT EXISTS reseller_slots integer;
-- On a sub-key: its parent, and whether its expiry follows the parent's (true) or is its own fixed term (false).
ALTER TABLE store_keys ADD COLUMN IF NOT EXISTS parent_api_key_id text REFERENCES api_keys(id) ON DELETE CASCADE;
ALTER TABLE store_keys ADD COLUMN IF NOT EXISTS follows_parent boolean NOT NULL DEFAULT false;
CREATE INDEX IF NOT EXISTS store_keys_parent_idx ON store_keys (parent_api_key_id) WHERE parent_api_key_id IS NOT NULL;
