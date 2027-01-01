CREATE TABLE "build_reports" (
	"id" uuid PRIMARY KEY,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"project_id" integer NOT NULL,
	"day" text NOT NULL,
	"commit_sha" text NOT NULL,
	"branch" text NOT NULL,
	"machine" text,
	"duration_ms" integer NOT NULL,
	"steps" jsonb NOT NULL,
	"apps" jsonb NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "build_reports_project_id_branch_day_idx" ON "build_reports" ("project_id","branch","day");--> statement-breakpoint
CREATE INDEX "build_reports_project_id_day_idx" ON "build_reports" ("project_id","day");--> statement-breakpoint
ALTER TABLE "build_reports" ADD CONSTRAINT "build_reports_project_id_projects_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE;