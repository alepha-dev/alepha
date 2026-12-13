ALTER TABLE "quests" ADD COLUMN "landing_at" timestamp with time zone;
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
          jsonb_array_length(coalesce("quests"."pull_requests", '[]'::jsonb)) > 0
          AND "pr"."url" IN (
            SELECT "own"->>'url'
            FROM jsonb_array_elements("quests"."pull_requests") AS "own"
          )
        )
        OR (
          jsonb_array_length(coalesce("quests"."pull_requests", '[]'::jsonb)) = 0
          AND "pr"."url" IN (
            SELECT "its"->>'url'
            FROM "epics", jsonb_array_elements(coalesce("epics"."pull_requests", '[]'::jsonb)) AS "its"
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
