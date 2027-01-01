CREATE TABLE `build_reports` (
	`id` text PRIMARY KEY,
	`created_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	`project_id` integer NOT NULL,
	`day` text NOT NULL,
	`commit_sha` text NOT NULL,
	`branch` text NOT NULL,
	`machine` text,
	`duration_ms` integer NOT NULL,
	`steps` text NOT NULL,
	`apps` text NOT NULL,
	CONSTRAINT `fk_build_reports_project_id_projects_id_fk` FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE UNIQUE INDEX `build_reports_project_id_branch_day_idx` ON `build_reports` (`project_id`,`branch`,`day`);--> statement-breakpoint
CREATE INDEX `build_reports_project_id_day_idx` ON `build_reports` (`project_id`,`day`);