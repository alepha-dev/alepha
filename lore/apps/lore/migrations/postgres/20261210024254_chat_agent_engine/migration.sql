ALTER TABLE "chat_agents" ADD COLUMN "host_id" uuid;--> statement-breakpoint
ALTER TABLE "chat_agents" ADD COLUMN "agent_account_id" uuid;--> statement-breakpoint
ALTER TABLE "chat_agents" ADD COLUMN "source" text;