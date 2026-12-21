ALTER TABLE "quests" ADD COLUMN "created_by_bot" jsonb;--> statement-breakpoint
ALTER TABLE "quests" ADD COLUMN "agent_bot" jsonb;--> statement-breakpoint
ALTER TABLE "quests" ADD COLUMN "completed_by_bot" jsonb;