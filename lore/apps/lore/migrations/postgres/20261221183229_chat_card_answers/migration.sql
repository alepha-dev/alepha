CREATE TABLE "chat_card_answers" (
	"id" uuid PRIMARY KEY,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"message_id" uuid NOT NULL,
	"room_id" uuid NOT NULL,
	"card_index" integer NOT NULL,
	"user_id" uuid
);
--> statement-breakpoint
CREATE UNIQUE INDEX "chat_card_answers_message_id_card_index_idx" ON "chat_card_answers" ("message_id","card_index");--> statement-breakpoint
ALTER TABLE "chat_card_answers" ADD CONSTRAINT "chat_card_answers_message_id_chat_messages_id_fkey" FOREIGN KEY ("message_id") REFERENCES "chat_messages"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "chat_card_answers" ADD CONSTRAINT "chat_card_answers_room_id_chat_rooms_id_fkey" FOREIGN KEY ("room_id") REFERENCES "chat_rooms"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "chat_card_answers" ADD CONSTRAINT "chat_card_answers_user_id_users_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE SET NULL;