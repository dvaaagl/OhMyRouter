-- Free trials, referrals and mass compensation. Shared by the Telegram bot and the web console.
ALTER TABLE store_keys ADD COLUMN IF NOT EXISTS is_trial boolean NOT NULL DEFAULT false;

-- NULL while the key is still being created, so a crash in between can be resumed but a
-- finished claim can never be repeated, even after its key is deleted.
ALTER TABLE trial_claims ADD COLUMN IF NOT EXISTS activated_at timestamptz;

-- One referrer per invited account. Qualified once the invitee pays, rewarded once a key got the bonus.
CREATE TABLE IF NOT EXISTS referrals (
  referee_id bigint PRIMARY KEY REFERENCES telegram_users(telegram_id),
  referrer_id bigint NOT NULL REFERENCES telegram_users(telegram_id),
  order_id text,
  qualified_at timestamptz,
  rewarded_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (referee_id <> referrer_id)
);
CREATE INDEX IF NOT EXISTS idx_referrals_referrer ON referrals(referrer_id, rewarded_at);

-- The id comes from the screen that asked for it, so pressing twice applies once.
CREATE TABLE IF NOT EXISTS compensations (
  id text PRIMARY KEY,
  days integer NOT NULL CHECK (days >= 0),
  tokens bigint NOT NULL DEFAULT 0 CHECK (tokens >= 0),
  message text NOT NULL,
  actor text NOT NULL,
  keys integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now()
);
