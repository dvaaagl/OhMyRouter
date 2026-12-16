-- Relays imported from a Vercel account that have no shared secret. The router must not send
-- its secret to them: such a relay passes every header on to the provider.
ALTER TABLE proxies ADD COLUMN IF NOT EXISTS relay_open boolean NOT NULL DEFAULT false;
