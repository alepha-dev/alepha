ALTER TABLE "code_ci_jobs" ADD COLUMN "exclusive" boolean;--> statement-breakpoint
ALTER TABLE "code_ci_jobs" ADD COLUMN "waited_ms" integer;--> statement-breakpoint
ALTER TABLE "code_ci_jobs" ADD COLUMN "waiting_since" text;--> statement-breakpoint
ALTER TABLE "code_ci_jobs" ADD COLUMN "reason" text;