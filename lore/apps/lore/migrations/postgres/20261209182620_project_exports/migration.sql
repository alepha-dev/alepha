CREATE TABLE "project_exports" (
	"id" uuid PRIMARY KEY,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"project_id" integer NOT NULL,
	"requested_by" uuid NOT NULL,
	"kinds" text[] NOT NULL,
	"format" text NOT NULL,
	"filters" jsonb NOT NULL,
	"status" text NOT NULL,
	"file_id" uuid,
	"manifest" jsonb,
	"error" text,
	"expires_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE INDEX "project_exports_project_id_requested_by_idx" ON "project_exports" ("project_id","requested_by");--> statement-breakpoint
CREATE INDEX "project_exports_expires_at_idx" ON "project_exports" ("expires_at");--> statement-breakpoint
ALTER TABLE "project_exports" ADD CONSTRAINT "project_exports_project_id_projects_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "project_exports" ADD CONSTRAINT "project_exports_requested_by_users_id_fkey" FOREIGN KEY ("requested_by") REFERENCES "users"("id") ON DELETE CASCADE;