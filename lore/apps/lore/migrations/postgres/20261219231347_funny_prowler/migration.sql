ALTER TABLE "projects" ADD COLUMN "review_policy" text;--> statement-breakpoint
ALTER TABLE "quests" ADD COLUMN "review_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "quests" ADD COLUMN "reviewed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "quests" ADD COLUMN "reviewed_by" uuid;--> statement-breakpoint
ALTER TABLE "quests" ADD CONSTRAINT "quests_reviewed_by_users_id_fkey" FOREIGN KEY ("reviewed_by") REFERENCES "users"("id") ON DELETE SET NULL;