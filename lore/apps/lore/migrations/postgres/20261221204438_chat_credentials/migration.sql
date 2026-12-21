CREATE TABLE "chat_credentials" (
	"id" uuid PRIMARY KEY,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"room_id" uuid NOT NULL,
	"sealed" text NOT NULL
);
--> statement-breakpoint
CREATE INDEX "chat_credentials_room_id_idx" ON "chat_credentials" ("room_id");--> statement-breakpoint
ALTER TABLE "chat_credentials" ADD CONSTRAINT "chat_credentials_room_id_chat_rooms_id_fkey" FOREIGN KEY ("room_id") REFERENCES "chat_rooms"("id") ON DELETE CASCADE;