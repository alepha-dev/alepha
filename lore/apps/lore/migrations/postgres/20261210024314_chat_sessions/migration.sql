CREATE TABLE "chat_sessions" (
	"id" uuid PRIMARY KEY,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"project_id" integer NOT NULL,
	"room_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"agent_key" text NOT NULL,
	"session_id" uuid NOT NULL,
	"started" boolean DEFAULT false NOT NULL,
	"host_id" uuid NOT NULL,
	"agent_cli" text NOT NULL,
	"workspace" text NOT NULL,
	"job_id" uuid,
	"active_answer_id" uuid,
	"last_message_id" uuid,
	"log_offset" integer DEFAULT 0 NOT NULL,
	"pending_command_id" uuid,
	"pending_message" text,
	"last_spoke_at" timestamp with time zone
);
--> statement-breakpoint
CREATE UNIQUE INDEX "chat_sessions_room_id_user_id_agent_key_idx" ON "chat_sessions" ("room_id","user_id","agent_key");--> statement-breakpoint
CREATE INDEX "chat_sessions_job_id_idx" ON "chat_sessions" ("job_id");--> statement-breakpoint
CREATE INDEX "chat_sessions_session_id_idx" ON "chat_sessions" ("session_id");--> statement-breakpoint
CREATE INDEX "chat_sessions_pending_command_id_idx" ON "chat_sessions" ("pending_command_id");--> statement-breakpoint
ALTER TABLE "chat_sessions" ADD CONSTRAINT "chat_sessions_room_id_chat_rooms_id_fkey" FOREIGN KEY ("room_id") REFERENCES "chat_rooms"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "chat_sessions" ADD CONSTRAINT "chat_sessions_user_id_users_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE;