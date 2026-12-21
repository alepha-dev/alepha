CREATE TABLE "chat_turn_calls" (
	"id" uuid PRIMARY KEY,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"answer_id" uuid NOT NULL,
	"room_id" uuid NOT NULL,
	"tool" text NOT NULL,
	"arguments_hash" text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "chat_turn_calls_answer_id_tool_arguments_hash_idx" ON "chat_turn_calls" ("answer_id","tool","arguments_hash");--> statement-breakpoint
ALTER TABLE "chat_turn_calls" ADD CONSTRAINT "chat_turn_calls_answer_id_chat_messages_id_fkey" FOREIGN KEY ("answer_id") REFERENCES "chat_messages"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "chat_turn_calls" ADD CONSTRAINT "chat_turn_calls_room_id_chat_rooms_id_fkey" FOREIGN KEY ("room_id") REFERENCES "chat_rooms"("id") ON DELETE CASCADE;