-- Two kinds of package: "unlimited" (use freely until expiry; optional daily fair use) and
-- "token" (a prepaid balance of weighted tokens that runs until used up or expired).
ALTER TABLE store_packages ADD COLUMN IF NOT EXISTS kind text NOT NULL DEFAULT 'unlimited' CHECK (kind IN ('unlimited', 'token'));
ALTER TABLE store_packages ADD COLUMN IF NOT EXISTS token_quota bigint CHECK (token_quota IS NULL OR token_quota > 0);
ALTER TABLE store_orders ADD COLUMN IF NOT EXISTS kind text NOT NULL DEFAULT 'unlimited';
ALTER TABLE store_orders ADD COLUMN IF NOT EXISTS token_quota bigint;

-- Token balance of a key. NULL quota = not token-metered. token_used counts every weighted token
-- the key ever spent; a key moved onto a token package starts again from zero.
ALTER TABLE api_keys ADD COLUMN IF NOT EXISTS token_quota bigint CHECK (token_quota IS NULL OR token_quota >= 0);
ALTER TABLE api_keys ADD COLUMN IF NOT EXISTS token_used bigint NOT NULL DEFAULT 0;
-- Highest balance notice sent since the last top-up: 0 none, 1 running low, 2 used up.
ALTER TABLE api_keys ADD COLUMN IF NOT EXISTS token_notice smallint NOT NULL DEFAULT 0;

-- Every change to a key's token balance, with who made it.
CREATE TABLE IF NOT EXISTS key_token_events (
  id bigserial PRIMARY KEY,
  api_key_id text NOT NULL REFERENCES api_keys(id) ON DELETE CASCADE,
  delta bigint NOT NULL,
  quota_after bigint,
  reason text NOT NULL,
  actor text NOT NULL,
  order_id text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_key_token_events_key ON key_token_events(api_key_id, created_at DESC);
