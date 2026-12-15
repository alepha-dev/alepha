-- The model price table (#Q5136, #E212): one new table, additive, seeded with the
-- current API prices per million tokens of the Claude models (cache write at the
-- five-minute rate). Other models stay unknown until an admin adds their row.
CREATE TABLE "model_prices" (
	"id" uuid PRIMARY KEY,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"model" text NOT NULL,
	"aliases" text[] DEFAULT '{}'::text[] NOT NULL,
	"input_per_m_tok" double precision NOT NULL,
	"output_per_m_tok" double precision NOT NULL,
	"cache_read_per_m_tok" double precision,
	"cache_write_per_m_tok" double precision,
	"per_request" double precision
);
--> statement-breakpoint
CREATE UNIQUE INDEX "model_prices_model_idx" ON "model_prices" ("model");
--> statement-breakpoint
INSERT INTO "model_prices" ("id", "model", "aliases", "input_per_m_tok", "output_per_m_tok", "cache_read_per_m_tok", "cache_write_per_m_tok") VALUES
  ('a9335a93-75f8-5fc7-89e8-ad1b973a7018', 'claude-fable-5-2', '{}'::text[], 8, 40, 0.2, 10),
  ('5215987a-dbb4-592d-bd52-9618c24a5fd1', 'claude-opus-5-5', ARRAY['claude-opus-5.5', 'claude-opus-5-5-high']::text[], 4, 20, 0.2, 5),
  ('4937b1bf-ca84-533c-b2cf-91865675fce7', 'claude-opus-5', '{}'::text[], 5, 25, 0.5, 6.25),
  ('362ec504-764a-5255-aa15-d32eacf46492', 'claude-opus-4-8', ARRAY['claude-opus-4.8']::text[], 5, 25, 0.5, 6.25),
  ('e1094870-0071-5bc3-be2a-a33f01849bd8', 'claude-sonnet-5-5', ARRAY['claude-sonnet-5.5']::text[], 2, 10, 0.1, 2.5),
  ('302a350b-c3e9-5581-a5f8-c46bcac86450', 'claude-sonnet-5', '{}'::text[], 2, 10, 0.2, 2.5),
  ('ae187d82-81c2-5fd6-b1ff-e22663137b46', 'claude-sonnet-4-6', ARRAY['claude-sonnet-4.6']::text[], 3, 15, 0.3, 3.75),
  ('efbf3113-c809-525a-a5eb-47862648e21a', 'claude-haiku-5-5', ARRAY['claude-haiku-5.5']::text[], 0.1, 0.5, 0.01, 0.125),
  ('8338ccbf-b94a-5de8-bee8-5629bd3ccd38', 'claude-haiku-4-5', ARRAY['claude-haiku-4.5']::text[], 1, 5, 0.1, 1.25);
