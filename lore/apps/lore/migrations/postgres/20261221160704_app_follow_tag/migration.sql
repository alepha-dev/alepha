ALTER TABLE "app_instances" ADD COLUMN "follow_tag" text;--> statement-breakpoint
ALTER TABLE "app_instances" ADD COLUMN "follow_due_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "app_instances" ADD COLUMN "follow_by" uuid;--> statement-breakpoint
ALTER TABLE "app_instances" ADD COLUMN "follow_error" text;