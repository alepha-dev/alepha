CREATE TABLE "landing_batch_sources" (
	"id" uuid PRIMARY KEY,
	"batch_id" uuid NOT NULL,
	"project_id" integer NOT NULL,
	"pull_request_id" uuid NOT NULL,
	"head_sha" text NOT NULL,
	"outcome" text DEFAULT 'taken' NOT NULL,
	"reason" text,
	"skipped_at" text,
	"note" text,
	"quest_ids" integer[] DEFAULT '{}'::integer[] NOT NULL,
	"epic_ids" integer[] DEFAULT '{}'::integer[] NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "landing_batches" (
	"id" uuid PRIMARY KEY,
	"project_id" integer NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"open_project_id" integer,
	"job_id" uuid,
	"runs" integer DEFAULT 0 NOT NULL,
	"landing_pull_request_id" uuid,
	"reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"ended_at" text
);
--> statement-breakpoint
CREATE INDEX "landing_batch_sources_batch_id_idx" ON "landing_batch_sources" ("batch_id");--> statement-breakpoint
CREATE INDEX "landing_batch_sources_pull_request_id_head_sha_idx" ON "landing_batch_sources" ("pull_request_id","head_sha");--> statement-breakpoint
CREATE UNIQUE INDEX "landing_batches_open_project_id_idx" ON "landing_batches" ("open_project_id");--> statement-breakpoint
CREATE INDEX "landing_batches_project_id_created_at_idx" ON "landing_batches" ("project_id","created_at");--> statement-breakpoint
ALTER TABLE "landing_batch_sources" ADD CONSTRAINT "landing_batch_sources_batch_id_landing_batches_id_fkey" FOREIGN KEY ("batch_id") REFERENCES "landing_batches"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "landing_batch_sources" ADD CONSTRAINT "landing_batch_sources_pull_request_id_pull_requests_id_fkey" FOREIGN KEY ("pull_request_id") REFERENCES "pull_requests"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "landing_batches" ADD CONSTRAINT "landing_batches_project_id_projects_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "landing_batches" ADD CONSTRAINT "landing_batches_landing_pull_request_id_pull_requests_id_fkey" FOREIGN KEY ("landing_pull_request_id") REFERENCES "pull_requests"("id") ON DELETE SET NULL;