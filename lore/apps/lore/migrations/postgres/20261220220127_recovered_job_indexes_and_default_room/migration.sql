ALTER TABLE "chat_messages" ADD COLUMN "host_job_id" uuid;--> statement-breakpoint
ALTER TABLE "chat_rooms" ADD COLUMN "is_default" boolean DEFAULT false NOT NULL;--> statement-breakpoint
UPDATE "chat_messages" SET "host_job_id" = ("agent_run"->>'jobId')::uuid WHERE "agent" = 'job' AND "host_job_id" IS NULL AND ("agent_run"->>'jobId') ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$';--> statement-breakpoint
UPDATE "chat_rooms" SET "is_default" = true, "archived_at" = NULL WHERE "name" = 'general' AND "private" = false AND "personal_of" IS NULL AND "direct_key" IS NULL AND "agent" IS NULL;--> statement-breakpoint
CREATE INDEX "chat_messages_host_job_id_idx" ON "chat_messages" ("host_job_id");--> statement-breakpoint
CREATE INDEX "job_cron_claims_instant_idx" ON "job_cron_claims" ("instant");