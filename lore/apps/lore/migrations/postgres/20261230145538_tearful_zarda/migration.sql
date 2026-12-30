CREATE TYPE "machines_upgrade_channel_enum" AS ENUM('stable', 'latest');--> statement-breakpoint
ALTER TABLE "machines" ADD COLUMN "pending_upgrade_auto" boolean;--> statement-breakpoint
ALTER TABLE "machines" ADD COLUMN "upgrade_auto" boolean;--> statement-breakpoint
ALTER TABLE "machines" ADD COLUMN "upgrade_channel" "machines_upgrade_channel_enum";--> statement-breakpoint
ALTER TABLE "machines" ADD COLUMN "upgrade_behind_since" text;--> statement-breakpoint
ALTER TABLE "machines" ADD COLUMN "upgrade_skipped" jsonb;--> statement-breakpoint
ALTER TABLE "machines" ADD COLUMN "upgrade_install_failures" jsonb;