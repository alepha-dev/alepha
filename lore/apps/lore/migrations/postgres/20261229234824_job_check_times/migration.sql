CREATE TABLE "job_check_times" (
	"id" uuid PRIMARY KEY,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"project_id" integer NOT NULL,
	"folder" text NOT NULL,
	"command" text NOT NULL,
	"runs" integer NOT NULL,
	"ms" integer NOT NULL,
	"steps" jsonb NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "job_check_times_project_id_folder_command_idx" ON "job_check_times" ("project_id","folder","command");--> statement-breakpoint
ALTER TABLE "job_check_times" ADD CONSTRAINT "job_check_times_project_id_projects_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE;