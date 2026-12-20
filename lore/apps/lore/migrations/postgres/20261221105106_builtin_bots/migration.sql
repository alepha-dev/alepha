ALTER TABLE "bots" ADD COLUMN "builtin" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "host_jobs" ADD COLUMN "bot" text;--> statement-breakpoint
ALTER TABLE "job_keys" ADD COLUMN "bot" text;