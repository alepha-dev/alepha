ALTER TABLE "notification_inbox" ADD COLUMN "source" text;--> statement-breakpoint
ALTER TABLE "project_events" ADD COLUMN "source" text;--> statement-breakpoint
CREATE INDEX "notification_inbox_source_idx" ON "notification_inbox" ("source");--> statement-breakpoint
CREATE INDEX "project_events_source_idx" ON "project_events" ("source");