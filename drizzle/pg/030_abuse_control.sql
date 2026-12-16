-- Fair-use quotas, abuse detection, key suspension, tickets, funnel and free trials.
-- Every value here is shared by the Telegram admin bot and the web console.

-- Fair-use daily token budget (weighted tokens, day boundary Asia/Jakarta). NULL = no budget.
ALTER TABLE store_packages ADD COLUMN IF NOT EXISTS fair_use_daily_tokens bigint CHECK (fair_use_daily_tokens IS NULL OR fair_use_daily_tokens > 0);
ALTER TABLE store_orders ADD COLUMN IF NOT EXISTS fair_use_daily_tokens bigint;

ALTER TABLE api_keys ADD COLUMN IF NOT EXISTS fair_use_daily_tokens bigint CHECK (fair_use_daily_tokens IS NULL OR fair_use_daily_tokens > 0);
-- Suspension. A suspended key is refused with 403 until an admin or the buyer lifts it.
ALTER TABLE api_keys ADD COLUMN IF NOT EXISTS suspended_at timestamptz;
ALTER TABLE api_keys ADD COLUMN IF NOT EXISTS suspend_reason text;
ALTER TABLE api_keys ADD COLUMN IF NOT EXISTS suspend_detail text;
ALTER TABLE api_keys ADD COLUMN IF NOT EXISTS self_unban_count integer NOT NULL DEFAULT 0 CHECK (self_unban_count >= 0);
-- After an unban the same reason does not suspend again until this day (Asia/Jakarta) is over.
ALTER TABLE api_keys ADD COLUMN IF NOT EXISTS suspend_grace_day date;
CREATE INDEX IF NOT EXISTS idx_api_keys_suspended ON api_keys(suspended_at) WHERE suspended_at IS NOT NULL;

-- Durable per-key usage per Jakarta day. Survives restarts, unlike the in-memory admission windows.
CREATE TABLE IF NOT EXISTS key_usage_daily (
  api_key_id text NOT NULL REFERENCES api_keys(id) ON DELETE CASCADE,
  day date NOT NULL,
  weighted_tokens bigint NOT NULL DEFAULT 0,
  input_tokens bigint NOT NULL DEFAULT 0,
  output_tokens bigint NOT NULL DEFAULT 0,
  cached_tokens bigint NOT NULL DEFAULT 0,
  requests integer NOT NULL DEFAULT 0,
  rejected integer NOT NULL DEFAULT 0,
  warned boolean NOT NULL DEFAULT false,
  PRIMARY KEY (api_key_id, day)
);
CREATE INDEX IF NOT EXISTS idx_key_usage_daily_day ON key_usage_daily(day, weighted_tokens DESC);

-- Every suspension and unban, with who did it.
CREATE TABLE IF NOT EXISTS key_suspension_events (
  id bigserial PRIMARY KEY,
  api_key_id text NOT NULL REFERENCES api_keys(id) ON DELETE CASCADE,
  action text NOT NULL CHECK (action IN ('SUSPEND','UNBAN')),
  actor text NOT NULL,
  reason text,
  detail text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_key_suspension_events_key ON key_suspension_events(api_key_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_key_suspension_events_created ON key_suspension_events(created_at DESC);

-- Support tickets between buyers and admins.
CREATE TABLE IF NOT EXISTS support_tickets (
  id text PRIMARY KEY,
  telegram_id bigint NOT NULL REFERENCES telegram_users(telegram_id),
  api_key_id text,
  subject text NOT NULL,
  status text NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN','ANSWERED','CLOSED')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_support_tickets_status ON support_tickets(status, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_support_tickets_user ON support_tickets(telegram_id, created_at DESC);

CREATE TABLE IF NOT EXISTS support_ticket_messages (
  id bigserial PRIMARY KEY,
  ticket_id text NOT NULL REFERENCES support_tickets(id) ON DELETE CASCADE,
  from_admin boolean NOT NULL,
  author_id bigint NOT NULL,
  body text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_support_ticket_messages_ticket ON support_ticket_messages(ticket_id, id);

-- Funnel: first time each user reached each step.
CREATE TABLE IF NOT EXISTS funnel_events (
  telegram_id bigint NOT NULL,
  step text NOT NULL CHECK (step IN ('START','JOINED','VIEW_PACKAGES','ORDER','PAID','TRIAL')),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (telegram_id, step)
);
CREATE INDEX IF NOT EXISTS idx_funnel_events_step ON funnel_events(step, created_at);

-- One free trial per Telegram account.
CREATE TABLE IF NOT EXISTS trial_claims (
  telegram_id bigint PRIMARY KEY REFERENCES telegram_users(telegram_id),
  api_key_id text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
