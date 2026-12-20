ALTER TABLE "chat_rooms" ADD COLUMN "is_default" boolean DEFAULT false NOT NULL;--> statement-breakpoint
UPDATE "chat_rooms" SET "is_default" = true, "archived_at" = NULL WHERE "name" = 'general' AND "private" = false AND "personal_of" IS NULL AND "direct_key" IS NULL AND "agent" IS NULL;
