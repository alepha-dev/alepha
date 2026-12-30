-- The built-in prompt `daily-brief` is gone (#Q6569). A project's row
-- configuring a built-in is keyed by its name: left there, its schedule would
-- come due every day for nothing, and it would hold the name against a custom
-- prompt. A custom prompt of that name stays. Past jobs keep the name they
-- ran under.
DELETE FROM "prompt_queue" WHERE "prompt" = 'daily-brief' AND NOT EXISTS (SELECT 1 FROM "prompts" WHERE "prompts"."project_id" = "prompt_queue"."project_id" AND "prompts"."name" = 'daily-brief' AND "prompts"."builtin" = false);--> statement-breakpoint
DELETE FROM "prompts" WHERE "name" = 'daily-brief' AND "builtin" = true;
