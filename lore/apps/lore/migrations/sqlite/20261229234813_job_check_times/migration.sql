CREATE TABLE `job_check_times` (
	`id` text PRIMARY KEY,
	`updated_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	`project_id` integer NOT NULL,
	`folder` text NOT NULL,
	`command` text NOT NULL,
	`runs` integer NOT NULL,
	`ms` integer NOT NULL,
	`steps` text NOT NULL,
	CONSTRAINT `fk_job_check_times_project_id_projects_id_fk` FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE UNIQUE INDEX `job_check_times_project_id_folder_command_idx` ON `job_check_times` (`project_id`,`folder`,`command`);