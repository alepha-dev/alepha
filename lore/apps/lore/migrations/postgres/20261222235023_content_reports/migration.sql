CREATE TABLE "content_reports" (
	"id" uuid PRIMARY KEY,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"project_id" integer NOT NULL,
	"kind" text NOT NULL,
	"target_id" text NOT NULL,
	"place" text NOT NULL,
	"reporter_id" uuid,
	"reported_user_id" uuid,
	"bot" text,
	"reason" text NOT NULL,
	"note" text,
	"content" text NOT NULL,
	"files" jsonb,
	"status" text NOT NULL,
	"resolved_at" timestamp with time zone,
	"resolved_by" uuid
);
--> statement-breakpoint
CREATE INDEX "content_reports_status_created_at_idx" ON "content_reports" ("status","created_at");--> statement-breakpoint
CREATE INDEX "content_reports_kind_target_id_idx" ON "content_reports" ("kind","target_id");--> statement-breakpoint
CREATE INDEX "content_reports_project_id_idx" ON "content_reports" ("project_id");--> statement-breakpoint
ALTER TABLE "content_reports" ADD CONSTRAINT "content_reports_project_id_projects_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "content_reports" ADD CONSTRAINT "content_reports_reporter_id_users_id_fkey" FOREIGN KEY ("reporter_id") REFERENCES "users"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "content_reports" ADD CONSTRAINT "content_reports_reported_user_id_users_id_fkey" FOREIGN KEY ("reported_user_id") REFERENCES "users"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "content_reports" ADD CONSTRAINT "content_reports_resolved_by_users_id_fkey" FOREIGN KEY ("resolved_by") REFERENCES "users"("id") ON DELETE SET NULL;