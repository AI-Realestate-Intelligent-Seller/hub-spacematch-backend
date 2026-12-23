CREATE TABLE ai_usage (
  recorded_at timestamptz NOT NULL DEFAULT now(),
  provider text NOT NULL,
  model text NOT NULL,
  input_tokens integer NOT NULL,
  output_tokens integer NOT NULL,
  estimated_usd numeric
);
--> statement-breakpoint
CREATE INDEX ai_usage_month ON ai_usage (provider, recorded_at);
--> statement-breakpoint
ALTER TABLE ai_usage ENABLE ROW LEVEL SECURITY;
