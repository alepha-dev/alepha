ALTER TABLE "job_keys" ADD COLUMN "chat_room_id" uuid;--> statement-breakpoint
ALTER TABLE "job_keys" ADD COLUMN "chat_session_id" uuid;--> statement-breakpoint
ALTER TABLE "job_keys" ADD COLUMN "chat_agent_id" uuid;--> statement-breakpoint
ALTER TABLE "job_keys" ADD COLUMN "allowed_tools" text[];