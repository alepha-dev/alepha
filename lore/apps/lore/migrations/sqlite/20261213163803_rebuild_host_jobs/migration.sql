-- `host_jobs.host_id` goes (#E207, #Q4968): a job runs on a machine. SQLite
-- removes a column with a foreign key only by rebuilding the table, so
-- `host_job_logs` was dropped just before and comes back just after.
PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_host_jobs` (
	`id` text PRIMARY KEY,
	`created_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	`project_id` integer NOT NULL,
	`machine_id` text,
	`kind` text NOT NULL,
	`status` text DEFAULT 'queued' NOT NULL,
	`input` text NOT NULL,
	`started_by` text,
	`started_by_job_id` text,
	`subject_type` text,
	`subject_id` text,
	`command_id` text,
	`queued_at` text NOT NULL,
	`busy_at` text,
	`started_at` text,
	`ended_at` text,
	`last_event_at` text,
	`reason` text,
	`exit_code` integer,
	`commit` text,
	`warning` text,
	`log_file_id` text,
	`log_bytes` integer,
	`log_truncated` integer,
	`prompt` text,
	`prompt_hash` text,
	`args` text,
	`cause` text,
	`result` text,
	`result_truncated` integer,
	`turns` integer,
	`input_tokens` integer,
	`output_tokens` integer,
	`cost_usd` real,
	`steps` text,
	CONSTRAINT `fk_host_jobs_project_id_projects_id_fk` FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON DELETE CASCADE,
	CONSTRAINT `fk_host_jobs_started_by_users_id_fk` FOREIGN KEY (`started_by`) REFERENCES `users`(`id`) ON DELETE SET NULL
);
--> statement-breakpoint
INSERT INTO `__new_host_jobs`(`id`, `created_at`, `updated_at`, `project_id`, `machine_id`, `kind`, `status`, `input`, `started_by`, `started_by_job_id`, `subject_type`, `subject_id`, `command_id`, `queued_at`, `busy_at`, `started_at`, `ended_at`, `last_event_at`, `reason`, `exit_code`, `commit`, `warning`, `log_file_id`, `log_bytes`, `log_truncated`, `prompt`, `prompt_hash`, `args`, `cause`, `result`, `result_truncated`, `turns`, `input_tokens`, `output_tokens`, `cost_usd`, `steps`) SELECT `id`, `created_at`, `updated_at`, `project_id`, `machine_id`, `kind`, `status`, `input`, `started_by`, `started_by_job_id`, `subject_type`, `subject_id`, `command_id`, `queued_at`, `busy_at`, `started_at`, `ended_at`, `last_event_at`, `reason`, `exit_code`, `commit`, `warning`, `log_file_id`, `log_bytes`, `log_truncated`, `prompt`, `prompt_hash`, `args`, `cause`, `result`, `result_truncated`, `turns`, `input_tokens`, `output_tokens`, `cost_usd`, `steps` FROM `host_jobs`;--> statement-breakpoint
-- alepha-allow-drop-table: #Q4968, the rebuild that removes host_id; the table is empty (every row went with its host) and host_job_logs is gone until the next migration
DROP TABLE `host_jobs`;--> statement-breakpoint
ALTER TABLE `__new_host_jobs` RENAME TO `host_jobs`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE INDEX `host_jobs_project_id_prompt_prompt_hash_status_ended_at_idx` ON `host_jobs` (`project_id`,`prompt`,`prompt_hash`,`status`,`ended_at`);--> statement-breakpoint
CREATE INDEX `host_jobs_machine_id_status_queued_at_idx` ON `host_jobs` (`machine_id`,`status`,`queued_at`);--> statement-breakpoint
CREATE INDEX `host_jobs_machine_id_queued_at_idx` ON `host_jobs` (`machine_id`,`queued_at`);--> statement-breakpoint
CREATE INDEX `host_jobs_project_id_queued_at_idx` ON `host_jobs` (`project_id`,`queued_at`);--> statement-breakpoint
CREATE INDEX `host_jobs_command_id_idx` ON `host_jobs` (`command_id`);--> statement-breakpoint
CREATE INDEX `host_jobs_project_id_subject_type_subject_id_idx` ON `host_jobs` (`project_id`,`subject_type`,`subject_id`);--> statement-breakpoint
CREATE INDEX `host_jobs_project_id_prompt_status_idx` ON `host_jobs` (`project_id`,`prompt`,`status`);