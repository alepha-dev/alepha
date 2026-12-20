-- Quest Flow only (#Q5776, #E246): the built-in `land-pull-requests` is
-- `land` now, and `fix-pr` / `review-pr` are gone. A project's row
-- configuring a built-in is keyed by its name, so it follows the rename
-- (unless the project already has a `land` row), and the rows configuring the
-- two deleted built-ins go. Runs waiting in the queue follow too. Past jobs
-- (`agent_jobs`) keep the name they ran under: the UI reads both as a landing.
UPDATE "prompts" SET "name" = 'land' WHERE "name" = 'land-pull-requests' AND "builtin" = true AND NOT EXISTS (SELECT 1 FROM "prompts" AS "other" WHERE "other"."project_id" = "prompts"."project_id" AND "other"."name" = 'land');--> statement-breakpoint
DELETE FROM "prompts" WHERE "name" IN ('fix-pr', 'review-pr') AND "builtin" = true;--> statement-breakpoint
UPDATE "prompt_queue" SET "prompt" = 'land' WHERE "prompt" = 'land-pull-requests';--> statement-breakpoint
DELETE FROM "prompt_queue" WHERE "prompt" IN ('fix-pr', 'review-pr');
