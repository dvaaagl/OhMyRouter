CREATE TABLE IF NOT EXISTS telegram_users (
  telegram_id bigint PRIMARY KEY,
  username text,
  first_name text NOT NULL DEFAULT '',
  is_banned boolean NOT NULL DEFAULT false,
  is_blocked boolean NOT NULL DEFAULT false,
  state text,
  state_data text,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_telegram_users_username ON telegram_users(lower(username));

CREATE TABLE IF NOT EXISTS store_packages (
  id text PRIMARY KEY,
  name text NOT NULL,
  price_idr integer NOT NULL CHECK (price_idr >= 0),
  active_days integer NOT NULL CHECK (active_days > 0),
  max_concurrent integer NOT NULL CHECK (max_concurrent > 0),
  rate_limit_rpm integer,
  active boolean NOT NULL DEFAULT true,
  recommended boolean NOT NULL DEFAULT false,
  sort_order integer NOT NULL DEFAULT 100,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO store_packages (id, name, price_idr, active_days, max_concurrent, recommended, sort_order) VALUES
  ('starter', 'Starter', 5000, 14, 2, false, 10),
  ('reguler', 'Reguler', 13500, 14, 3, true, 20),
  ('pro', 'Pro', 20000, 14, 5, false, 30)
ON CONFLICT (id) DO NOTHING;

CREATE TABLE IF NOT EXISTS store_promos (
  code text PRIMARY KEY,
  percent integer NOT NULL CHECK (percent BETWEEN 1 AND 100),
  max_uses integer,
  used integer NOT NULL DEFAULT 0,
  expires_at timestamptz,
  active boolean NOT NULL DEFAULT true,
  is_public boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS store_orders (
  id text PRIMARY KEY,
  telegram_id bigint NOT NULL REFERENCES telegram_users(telegram_id),
  package_id text NOT NULL REFERENCES store_packages(id),
  package_name text NOT NULL,
  active_days integer NOT NULL,
  max_concurrent integer NOT NULL,
  rate_limit_rpm integer,
  amount_idr integer NOT NULL,
  discount_idr integer NOT NULL DEFAULT 0,
  promo_code text,
  renew_api_key_id text,
  gateway_tx_id text UNIQUE,
  api_key_id text,
  proof_file_id text,
  status text NOT NULL DEFAULT 'awaiting_payment' CHECK (status IN ('awaiting_payment','awaiting_review','fulfilling','paid','rejected','cancelled','expired')),
  reviewed_by bigint,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  paid_at timestamptz
);
CREATE INDEX IF NOT EXISTS idx_store_orders_user ON store_orders(telegram_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_store_orders_status ON store_orders(status, created_at);

CREATE TABLE IF NOT EXISTS store_keys (
  api_key_id text PRIMARY KEY REFERENCES api_keys(id) ON DELETE CASCADE,
  telegram_id bigint NOT NULL REFERENCES telegram_users(telegram_id),
  package_name text NOT NULL,
  label text,
  deleted_at timestamptz,
  expires_at timestamptz NOT NULL,
  warned_at timestamptz,
  expired_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_store_keys_user ON store_keys(telegram_id);
CREATE INDEX IF NOT EXISTS idx_store_keys_expiry ON store_keys(expires_at) WHERE expired_at IS NULL;

CREATE TABLE IF NOT EXISTS store_settings (
  key text PRIMARY KEY,
  value text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);
