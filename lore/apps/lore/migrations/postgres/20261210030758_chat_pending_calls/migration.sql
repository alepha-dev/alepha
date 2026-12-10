CREATE TYPE "chat_pending_calls_status_enum" AS ENUM('pending', 'approved', 'denied', 'consumed');--> statement-breakpoint
CREATE TABLE "chat_pending_calls" (
	"id" uuid PRIMARY KEY,
	"project_id" integer NOT NULL,
	"room_id" uuid NOT NULL,
	"message_id" uuid NOT NULL,
	"session_id" uuid NOT NULL,
	"job_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"tool" text NOT NULL,
	"arguments" jsonb NOT NULL,
	"arguments_hash" text NOT NULL,
	"status" "chat_pending_calls_status_enum" NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"decided_at" timestamp with time zone,
	"expires_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE INDEX "chat_pending_calls_session_id_user_id_tool_arguments_hash_idx" ON "chat_pending_calls" ("session_id","user_id","tool","arguments_hash");--> statement-breakpoint
CREATE INDEX "chat_pending_calls_message_id_idx" ON "chat_pending_calls" ("message_id");--> statement-breakpoint
CREATE INDEX "chat_pending_calls_project_id_idx" ON "chat_pending_calls" ("project_id");