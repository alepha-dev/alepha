ALTER TABLE "workflow_dispatches" ADD COLUMN "started_by_job_id" uuid;--> statement-breakpoint
CREATE INDEX "workflow_dispatches_started_by_job_id_idx" ON "workflow_dispatches" ("started_by_job_id");