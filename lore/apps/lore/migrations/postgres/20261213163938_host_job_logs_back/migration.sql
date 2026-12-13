CREATE TABLE "host_job_logs" (
	"id" uuid PRIMARY KEY,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"job_id" uuid NOT NULL,
	"stream" text NOT NULL,
	"offset" integer NOT NULL,
	"data" text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "host_job_logs_job_id_stream_offset_idx" ON "host_job_logs" ("job_id","stream","offset");--> statement-breakpoint
ALTER TABLE "host_job_logs" ADD CONSTRAINT "host_job_logs_job_id_host_jobs_id_fkey" FOREIGN KEY ("job_id") REFERENCES "host_jobs"("id") ON DELETE CASCADE;