ALTER TABLE "host_jobs" ADD COLUMN "shared" boolean;--> statement-breakpoint
ALTER TABLE "host_jobs" ADD COLUMN "busy_on" uuid;