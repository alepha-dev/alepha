CREATE TYPE "chat_session_wakes_kind_enum" AS ENUM('timer', 'event');--> statement-breakpoint
CREATE TABLE "chat_session_wakes" (
	"id" uuid PRIMARY KEY,
	"project_id" integer NOT NULL,
	"room_id" uuid NOT NULL,
	"pending_room_id" uuid,
	"user_id" uuid NOT NULL,
	"kind" "chat_session_wakes_kind_enum" NOT NULL,
	"note" text NOT NULL,
	"wake_at" timestamp with time zone,
	"event" text,
	"subject_kind" text,
	"subject_id" text,
	"chain" integer NOT NULL,
	"chain_started_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"fired_at" timestamp with time zone,
	"cancelled_at" timestamp with time zone,
	"cancel_reason" text
);
--> statement-breakpoint
ALTER TABLE "chat_messages" ADD COLUMN "wake" jsonb;--> statement-breakpoint
CREATE UNIQUE INDEX "chat_session_wakes_pending_room_id_idx" ON "chat_session_wakes" ("pending_room_id");--> statement-breakpoint
CREATE INDEX "chat_session_wakes_room_id_created_at_idx" ON "chat_session_wakes" ("room_id","created_at");--> statement-breakpoint
CREATE INDEX "chat_session_wakes_project_id_idx" ON "chat_session_wakes" ("project_id");