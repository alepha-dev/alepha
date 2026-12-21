CREATE TABLE `job_pings` (
	`id` text PRIMARY KEY,
	`created_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	`job_id` text NOT NULL,
	`member_id` text NOT NULL,
	`channels` text NOT NULL,
	`project_channel_ids` text NOT NULL,
	CONSTRAINT `fk_job_pings_job_id_host_jobs_id_fk` FOREIGN KEY (`job_id`) REFERENCES `host_jobs`(`id`) ON DELETE CASCADE,
	CONSTRAINT `fk_job_pings_member_id_users_id_fk` FOREIGN KEY (`member_id`) REFERENCES `users`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE UNIQUE INDEX `job_pings_job_id_member_id_idx` ON `job_pings` (`job_id`,`member_id`);--> statement-breakpoint
CREATE INDEX `job_pings_member_id_idx` ON `job_pings` (`member_id`);