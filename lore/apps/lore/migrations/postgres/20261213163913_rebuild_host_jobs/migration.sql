ALTER TABLE "host_jobs" DROP CONSTRAINT "host_jobs_host_id_hosts_id_fkey";--> statement-breakpoint
ALTER TABLE "host_jobs" DROP CONSTRAINT "host_jobs_command_id_host_commands_id_fkey";--> statement-breakpoint
DROP INDEX "host_jobs_host_id_status_queued_at_idx";--> statement-breakpoint
DROP INDEX "host_jobs_host_id_queued_at_idx";--> statement-breakpoint
ALTER TABLE "host_jobs" DROP COLUMN "host_id";--> statement-breakpoint
CREATE INDEX "host_jobs_machine_id_status_queued_at_idx" ON "host_jobs" ("machine_id","status","queued_at");--> statement-breakpoint
CREATE INDEX "host_jobs_machine_id_queued_at_idx" ON "host_jobs" ("machine_id","queued_at");