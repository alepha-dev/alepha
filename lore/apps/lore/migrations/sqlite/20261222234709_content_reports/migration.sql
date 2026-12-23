CREATE TABLE `content_reports` (
	`id` text PRIMARY KEY,
	`created_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	`project_id` integer NOT NULL,
	`kind` text NOT NULL,
	`target_id` text NOT NULL,
	`place` text NOT NULL,
	`reporter_id` text,
	`reported_user_id` text,
	`bot` text,
	`reason` text NOT NULL,
	`note` text,
	`content` text NOT NULL,
	`files` text,
	`status` text NOT NULL,
	`resolved_at` integer,
	`resolved_by` text,
	CONSTRAINT `fk_content_reports_project_id_projects_id_fk` FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON DELETE CASCADE,
	CONSTRAINT `fk_content_reports_reporter_id_users_id_fk` FOREIGN KEY (`reporter_id`) REFERENCES `users`(`id`) ON DELETE SET NULL,
	CONSTRAINT `fk_content_reports_reported_user_id_users_id_fk` FOREIGN KEY (`reported_user_id`) REFERENCES `users`(`id`) ON DELETE SET NULL,
	CONSTRAINT `fk_content_reports_resolved_by_users_id_fk` FOREIGN KEY (`resolved_by`) REFERENCES `users`(`id`) ON DELETE SET NULL
);
--> statement-breakpoint
CREATE INDEX `content_reports_status_created_at_idx` ON `content_reports` (`status`,`created_at`);--> statement-breakpoint
CREATE INDEX `content_reports_kind_target_id_idx` ON `content_reports` (`kind`,`target_id`);--> statement-breakpoint
CREATE INDEX `content_reports_project_id_idx` ON `content_reports` (`project_id`);