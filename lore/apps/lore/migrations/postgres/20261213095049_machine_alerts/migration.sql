ALTER TABLE "machines" ADD COLUMN "notified_expired_at" text;--> statement-breakpoint
ALTER TABLE "machines" ADD COLUMN "alert_disk_percent" integer;--> statement-breakpoint
ALTER TABLE "machines" ADD COLUMN "alert_memory_percent" integer;--> statement-breakpoint
ALTER TABLE "machines" ADD COLUMN "resource_alerts" jsonb;