ALTER TABLE "app_instances" ADD COLUMN "redeploy_due_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "app_instances" ADD COLUMN "redeploy_reason" text;--> statement-breakpoint
ALTER TABLE "app_instances" ADD COLUMN "redeploy_error" text;