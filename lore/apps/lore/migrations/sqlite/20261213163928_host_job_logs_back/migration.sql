CREATE TABLE `host_job_logs` (
	`id` text PRIMARY KEY,
	`created_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	`job_id` text NOT NULL,
	`stream` text NOT NULL,
	`offset` integer NOT NULL,
	`data` text NOT NULL,
	CONSTRAINT `fk_host_job_logs_job_id_host_jobs_id_fk` FOREIGN KEY (`job_id`) REFERENCES `host_jobs`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE UNIQUE INDEX `host_job_logs_job_id_stream_offset_idx` ON `host_job_logs` (`job_id`,`stream`,`offset`);