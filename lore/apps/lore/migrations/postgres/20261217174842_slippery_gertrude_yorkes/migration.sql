CREATE TYPE "chat_sessions_source_override_enum" AS ENUM('none');--> statement-breakpoint
ALTER TABLE "chat_sessions" ADD COLUMN "model" text;--> statement-breakpoint
ALTER TABLE "chat_sessions" ADD COLUMN "model_override" text;--> statement-breakpoint
ALTER TABLE "chat_sessions" ADD COLUMN "source_override" "chat_sessions_source_override_enum";--> statement-breakpoint
ALTER TABLE "chat_sessions" ADD COLUMN "context_tokens" integer;--> statement-breakpoint
ALTER TABLE "chat_sessions" ADD COLUMN "context_window" integer;--> statement-breakpoint
ALTER TABLE "chat_sessions" ADD COLUMN "turns" integer;--> statement-breakpoint
ALTER TABLE "chat_sessions" ADD COLUMN "last_turn_ms" integer;--> statement-breakpoint
ALTER TABLE "chat_sessions" ADD COLUMN "commit" text;--> statement-breakpoint
ALTER TABLE "chat_sessions" ADD COLUMN "ref" text;