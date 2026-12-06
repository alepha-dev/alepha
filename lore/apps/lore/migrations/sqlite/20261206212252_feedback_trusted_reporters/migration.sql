CREATE TABLE `feedback_trusted_reporters` (
	`id` integer PRIMARY KEY AUTOINCREMENT,
	`created_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	`project_id` integer NOT NULL,
	`user_id` text NOT NULL,
	`trusted_by` text,
	CONSTRAINT `fk_feedback_trusted_reporters_project_id_projects_id_fk` FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON DELETE CASCADE,
	CONSTRAINT `fk_feedback_trusted_reporters_user_id_users_id_fk` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE CASCADE,
	CONSTRAINT `fk_feedback_trusted_reporters_trusted_by_users_id_fk` FOREIGN KEY (`trusted_by`) REFERENCES `users`(`id`) ON DELETE SET NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `feedback_trusted_reporters_project_id_user_id_idx` ON `feedback_trusted_reporters` (`project_id`,`user_id`);