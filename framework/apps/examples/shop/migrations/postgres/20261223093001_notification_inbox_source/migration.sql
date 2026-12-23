ALTER TABLE "notification_inbox" ADD COLUMN "source" text;--> statement-breakpoint
CREATE INDEX "notification_inbox_source_idx" ON "notification_inbox" ("source");