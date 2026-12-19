-- Admin-set context windows and output caps. model_id '*' is the provider-wide default.
CREATE TABLE IF NOT EXISTS model_context_limits (
  provider text NOT NULL,
  model_id text NOT NULL,
  context_tokens integer,
  max_output_tokens integer,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (provider, model_id)
);
