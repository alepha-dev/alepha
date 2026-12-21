CREATE TABLE "job_pings" (
	"id" uuid PRIMARY KEY,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"job_id" uuid NOT NULL,
	"member_id" uuid NOT NULL,
	"channels" text[] NOT NULL,
	"project_channel_ids" text[] NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "job_pings_job_id_member_id_idx" ON "job_pings" ("job_id","member_id");--> statement-breakpoint
CREATE INDEX "job_pings_member_id_idx" ON "job_pings" ("member_id");--> statement-breakpoint
ALTER TABLE "job_pings" ADD CONSTRAINT "job_pings_job_id_host_jobs_id_fkey" FOREIGN KEY ("job_id") REFERENCES "host_jobs"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "job_pings" ADD CONSTRAINT "job_pings_member_id_users_id_fkey" FOREIGN KEY ("member_id") REFERENCES "users"("id") ON DELETE CASCADE;