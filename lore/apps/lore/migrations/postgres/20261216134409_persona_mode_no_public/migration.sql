-- No public persona mode any more (#Q5259): a deployed copy signs personas
-- in through Lore's tickets only. A copy left in `public` keeps its key and
-- goes to `agents`; the deployments that recorded `public` read `agents`,
-- the mode their tickets kept working in. The mode row's readable copy
-- follows (its sealed value cannot be rewritten here: a deploy delivers a
-- sealed `public` as `agents`), and the login cards' snapshot goes. Such a
-- copy still runs `public` with its cards until it is deployed again: it is
-- owed a redeploy, which Lore runs within a minute (AppRedeployService).
ALTER TABLE "app_instances" ALTER COLUMN "persona_mode" SET DATA TYPE text;--> statement-breakpoint
UPDATE "app_instances" SET "redeploy_due_at" = now(), "redeploy_reason" = COALESCE(NULLIF("redeploy_reason", '') || ', ', '') || 'persona mode changed' WHERE "persona_mode" = 'public';--> statement-breakpoint
UPDATE "app_instances" SET "persona_mode" = 'agents' WHERE "persona_mode" = 'public';--> statement-breakpoint
DROP TYPE "app_instances_persona_mode_enum";--> statement-breakpoint
CREATE TYPE "app_instances_persona_mode_enum" AS ENUM('off', 'agents');--> statement-breakpoint
ALTER TABLE "app_instances" ALTER COLUMN "persona_mode" SET DATA TYPE "app_instances_persona_mode_enum" USING "persona_mode"::"app_instances_persona_mode_enum";--> statement-breakpoint
ALTER TABLE "deployments" ALTER COLUMN "persona_mode" SET DATA TYPE text;--> statement-breakpoint
UPDATE "deployments" SET "persona_mode" = 'agents' WHERE "persona_mode" = 'public';--> statement-breakpoint
DROP TYPE "deployments_persona_mode_enum";--> statement-breakpoint
CREATE TYPE "deployments_persona_mode_enum" AS ENUM('off', 'agents');--> statement-breakpoint
ALTER TABLE "deployments" ALTER COLUMN "persona_mode" SET DATA TYPE "deployments_persona_mode_enum" USING "persona_mode"::"deployments_persona_mode_enum";--> statement-breakpoint
UPDATE "app_secrets" SET "value" = 'agents' WHERE "key" = 'LORE_PERSONA_MODE' AND "value" = 'public';--> statement-breakpoint
DELETE FROM "app_secrets" WHERE "key" = 'LORE_PERSONAS';
