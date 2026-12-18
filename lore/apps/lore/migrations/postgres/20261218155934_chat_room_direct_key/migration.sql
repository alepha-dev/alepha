ALTER TABLE "chat_rooms" ADD COLUMN "direct_key" text;--> statement-breakpoint
CREATE UNIQUE INDEX "chat_rooms_project_id_direct_key_idx" ON "chat_rooms" ("project_id","direct_key");