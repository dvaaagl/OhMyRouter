-- Per-request input cap and allowed models, set by the shop from the package or the free trial.
-- NULL means no cap / every model.
ALTER TABLE api_keys ADD COLUMN IF NOT EXISTS max_input_tokens integer;
ALTER TABLE store_packages ADD COLUMN IF NOT EXISTS max_input_tokens integer;
ALTER TABLE store_packages ADD COLUMN IF NOT EXISTS model_allowlist jsonb;
ALTER TABLE store_orders ADD COLUMN IF NOT EXISTS max_input_tokens integer;
ALTER TABLE store_orders ADD COLUMN IF NOT EXISTS model_allowlist jsonb;
