CREATE TABLE `project_exports` (
	`id` text PRIMARY KEY,
	`created_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	`project_id` integer NOT NULL,
	`requested_by` text NOT NULL,
	`kinds` text NOT NULL,
	`format` text NOT NULL,
	`filters` text NOT NULL,
	`status` text NOT NULL,
	`file_id` text,
	`manifest` text,
	`error` text,
	`expires_at` integer NOT NULL,
	CONSTRAINT `fk_project_exports_project_id_projects_id_fk` FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON DELETE CASCADE,
	CONSTRAINT `fk_project_exports_requested_by_users_id_fk` FOREIGN KEY (`requested_by`) REFERENCES `users`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE INDEX `project_exports_project_id_requested_by_idx` ON `project_exports` (`project_id`,`requested_by`);--> statement-breakpoint
CREATE INDEX `project_exports_expires_at_idx` ON `project_exports` (`expires_at`);