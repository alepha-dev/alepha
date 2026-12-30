ALTER TABLE `code_ci_runs` ADD `started_by_job_id` text;--> statement-breakpoint
CREATE INDEX `code_ci_runs_started_by_job_id_idx` ON `code_ci_runs` (`started_by_job_id`);