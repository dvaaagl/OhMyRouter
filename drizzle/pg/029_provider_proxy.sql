-- Apply Proxy settings per provider slug: { mode, proxyIds, rotation }.
-- Providers set to Off stay in excluded_providers_json.
ALTER TABLE proxy_settings ADD COLUMN IF NOT EXISTS provider_proxy_json jsonb NOT NULL DEFAULT '{}'::jsonb;
