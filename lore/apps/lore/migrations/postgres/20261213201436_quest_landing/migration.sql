ALTER TABLE "quests" ADD COLUMN "landing_at" timestamp with time zone;
--> statement-breakpoint
-- A pull_requests document stored as a JSON string scalar is the array it
-- spells. Rows written through Bun.SQL, before #Q4679 moved Bun to Drizzle
-- Postgres, were encoded twice: jsonb_array_length refused them, and the
-- update below failed on every boot (#Q5127).
-- Only a string spelling an array is unwrapped; the backfill below reads
-- any other shape as no pull request at all, so no row can fail it.
UPDATE "quests" SET "pull_requests" = ("pull_requests" #>> '{}')::jsonb
WHERE jsonb_typeof("pull_requests") = 'string'
  AND ("pull_requests" #>> '{}') ~ '^\s*\[';
--> statement-breakpoint
UPDATE "epics" SET "pull_requests" = ("pull_requests" #>> '{}')::jsonb
WHERE jsonb_typeof("pull_requests") = 'string'
  AND ("pull_requests" #>> '{}') ~ '^\s*\[';
--> statement-breakpoint
-- The landing status (#Q5099): a completed quest that carries an open or
-- draft pull request (its own when it records any, else its epic's), a job's
-- or a person's, is landing, as completeQuest now marks it. Runs once, as a
-- migration does: a quest completed later is marked by completeQuest alone.
UPDATE "quests" SET "landing_at" = "completed_at"
WHERE "completed_at" IS NOT NULL
  AND "landing_at" IS NULL
  AND EXISTS (
    SELECT 1 FROM "pull_requests" AS "pr"
    WHERE "pr"."project_id" = "quests"."project_id"
      AND "pr"."state" IN ('open', 'draft')
      AND (
        (
          jsonb_array_length(CASE WHEN jsonb_typeof("quests"."pull_requests") = 'array' THEN "quests"."pull_requests" ELSE '[]'::jsonb END) > 0
          AND "pr"."url" IN (
            SELECT "own"->>'url'
            FROM jsonb_array_elements(CASE WHEN jsonb_typeof("quests"."pull_requests") = 'array' THEN "quests"."pull_requests" ELSE '[]'::jsonb END) AS "own"
          )
        )
        OR (
          jsonb_array_length(CASE WHEN jsonb_typeof("quests"."pull_requests") = 'array' THEN "quests"."pull_requests" ELSE '[]'::jsonb END) = 0
          AND "pr"."url" IN (
            SELECT "its"->>'url'
            FROM "epics", jsonb_array_elements(CASE WHEN jsonb_typeof("epics"."pull_requests") = 'array' THEN "epics"."pull_requests" ELSE '[]'::jsonb END) AS "its"
            WHERE "epics"."id" = "quests"."epic_id"
          )
        )
      )
  );
--> statement-breakpoint
-- An epic completed with a landing quest is landing (#Q5099).
UPDATE "epics" SET "status" = 'landing'
WHERE "status" = 'completed'
  AND EXISTS (
    SELECT 1 FROM "quests"
    WHERE "quests"."epic_id" = "epics"."id"
      AND "quests"."landing_at" IS NOT NULL
  );
