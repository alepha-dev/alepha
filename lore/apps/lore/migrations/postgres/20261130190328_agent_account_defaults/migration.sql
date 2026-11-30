-- Agent accounts decide the agent (#Q4636, epic #E187): a project's default
-- Agent host and agent account; prompts and their queue store an account by
-- name instead of an agent (none today: Claude is the only agent left, so the
-- stored agent goes); a host's announced agentAccounts flag; the check job and
-- its status columns go, the status is derived from the inventory; Gemini
-- models stored on a prompt go back to the default.
ALTER TABLE "hosts" ADD COLUMN "jobs_agent_accounts" boolean;--> statement-breakpoint
ALTER TABLE "projects" ADD COLUMN "default_host_id" uuid;--> statement-breakpoint
ALTER TABLE "projects" ADD COLUMN "default_agent_account_id" uuid;--> statement-breakpoint
ALTER TABLE "prompt_queue" ADD COLUMN "agent_account" text;--> statement-breakpoint
ALTER TABLE "prompts" ADD COLUMN "agent_account" text;--> statement-breakpoint
ALTER TABLE "hosts" DROP COLUMN "agent_status";--> statement-breakpoint
ALTER TABLE "hosts" DROP COLUMN "agent_checked_at";--> statement-breakpoint
ALTER TABLE "hosts" DROP COLUMN "agent_error";--> statement-breakpoint
ALTER TABLE "prompt_queue" DROP COLUMN "agent";--> statement-breakpoint
ALTER TABLE "prompts" DROP COLUMN "agent";--> statement-breakpoint
UPDATE "prompts" SET "model" = NULL WHERE "model" LIKE 'gemini%';--> statement-breakpoint
UPDATE "prompt_queue" SET "model" = NULL WHERE "model" LIKE 'gemini%';--> statement-breakpoint
DELETE FROM "host_jobs" WHERE "kind" = 'check';
