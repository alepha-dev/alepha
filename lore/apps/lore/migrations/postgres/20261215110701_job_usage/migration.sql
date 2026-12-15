-- Job usage on its quests (#Q5135, #E212): two nullable host_jobs columns and one nullable quest_usage column, additive.
ALTER TABLE "host_jobs" ADD COLUMN "cache_read_tokens" integer;--> statement-breakpoint
ALTER TABLE "host_jobs" ADD COLUMN "cache_write_tokens" integer;--> statement-breakpoint
ALTER TABLE "quest_usage" ADD COLUMN "split" text;