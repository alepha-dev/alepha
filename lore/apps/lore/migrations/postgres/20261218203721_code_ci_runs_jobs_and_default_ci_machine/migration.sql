CREATE TABLE "code_ci_jobs" (
	"id" uuid PRIMARY KEY,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"run_id" uuid NOT NULL,
	"job_key" text NOT NULL,
	"name" text NOT NULL,
	"needs" text[],
	"status" text DEFAULT 'queued' NOT NULL,
	"machine_id" uuid,
	"host_job_id" uuid,
	"started_at" text,
	"ended_at" text,
	"exit_code" integer,
	"steps_summary" jsonb
);
--> statement-breakpoint
CREATE TABLE "code_ci_runs" (
	"id" uuid PRIMARY KEY,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"project_id" integer NOT NULL,
	"repository_id" integer NOT NULL,
	"pipeline_id" uuid,
	"run_number" integer NOT NULL,
	"rerun_of_run_id" uuid,
	"pipeline_slug" text NOT NULL,
	"pipeline_name" text NOT NULL,
	"event" text NOT NULL,
	"ref" text NOT NULL,
	"sha" text NOT NULL,
	"pull_request_number" integer,
	"parent_job_id" uuid,
	"inputs" jsonb,
	"snapshot" jsonb NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"started_at" text,
	"ended_at" text,
	"triggered_by" uuid
);
--> statement-breakpoint
ALTER TABLE "projects" ADD COLUMN "default_ci_machine_id" uuid;--> statement-breakpoint
CREATE UNIQUE INDEX "code_ci_jobs_run_id_job_key_idx" ON "code_ci_jobs" ("run_id","job_key");--> statement-breakpoint
CREATE INDEX "code_ci_jobs_status_idx" ON "code_ci_jobs" ("status");--> statement-breakpoint
CREATE INDEX "code_ci_jobs_host_job_id_idx" ON "code_ci_jobs" ("host_job_id");--> statement-breakpoint
CREATE UNIQUE INDEX "code_ci_runs_repository_id_run_number_idx" ON "code_ci_runs" ("repository_id","run_number");--> statement-breakpoint
CREATE INDEX "code_ci_runs_repository_id_created_at_idx" ON "code_ci_runs" ("repository_id","created_at");--> statement-breakpoint
CREATE INDEX "code_ci_runs_project_id_status_idx" ON "code_ci_runs" ("project_id","status");--> statement-breakpoint
CREATE INDEX "code_ci_runs_repository_id_pipeline_slug_sha_idx" ON "code_ci_runs" ("repository_id","pipeline_slug","sha");--> statement-breakpoint
ALTER TABLE "code_ci_jobs" ADD CONSTRAINT "code_ci_jobs_run_id_code_ci_runs_id_fkey" FOREIGN KEY ("run_id") REFERENCES "code_ci_runs"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "code_ci_runs" ADD CONSTRAINT "code_ci_runs_project_id_projects_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "code_ci_runs" ADD CONSTRAINT "code_ci_runs_repository_id_code_repositories_id_fkey" FOREIGN KEY ("repository_id") REFERENCES "code_repositories"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "code_ci_runs" ADD CONSTRAINT "code_ci_runs_pipeline_id_code_ci_pipelines_id_fkey" FOREIGN KEY ("pipeline_id") REFERENCES "code_ci_pipelines"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "code_ci_runs" ADD CONSTRAINT "code_ci_runs_triggered_by_users_id_fkey" FOREIGN KEY ("triggered_by") REFERENCES "users"("id") ON DELETE SET NULL;