ALTER TABLE "machines" ADD COLUMN "pending_upgrade_version" text;--> statement-breakpoint
ALTER TABLE "machines" ADD COLUMN "pending_upgrade_by" text;--> statement-breakpoint
ALTER TABLE "machines" ADD COLUMN "pending_upgrade_at" text;