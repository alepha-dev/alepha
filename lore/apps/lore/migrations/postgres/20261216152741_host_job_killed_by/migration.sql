CREATE TYPE "host_jobs_killed_by_enum" AS ENUM('memory');--> statement-breakpoint
ALTER TABLE "host_jobs" ADD COLUMN "killed_by" "host_jobs_killed_by_enum";