-- A chat send's idempotency key (#Q5199): one nullable column and a unique index, additive. NULLs are distinct, so existing rows and keyless sends never collide.
ALTER TABLE "chat_messages" ADD COLUMN "idempotency_key" text;--> statement-breakpoint
CREATE UNIQUE INDEX "chat_messages_room_id_author_id_idempotency_key_idx" ON "chat_messages" ("room_id","author_id","idempotency_key");