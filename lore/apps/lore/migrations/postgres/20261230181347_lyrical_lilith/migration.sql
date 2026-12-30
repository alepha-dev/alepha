ALTER TABLE "code_ci_pipelines" ADD COLUMN "next_run_at" text;--> statement-breakpoint
CREATE INDEX "code_ci_pipelines_next_run_at_idx" ON "code_ci_pipelines" ("next_run_at");