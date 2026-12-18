CREATE TABLE `code_ci_pipelines` (
	`id` text PRIMARY KEY,
	`created_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	`project_id` integer NOT NULL,
	`repository_id` integer NOT NULL,
	`slug` text NOT NULL,
	`name` text NOT NULL,
	`enabled` integer DEFAULT true NOT NULL,
	`triggers` text NOT NULL,
	`jobs` text NOT NULL,
	`updated_by` text,
	CONSTRAINT `fk_code_ci_pipelines_project_id_projects_id_fk` FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON DELETE CASCADE,
	CONSTRAINT `fk_code_ci_pipelines_repository_id_code_repositories_id_fk` FOREIGN KEY (`repository_id`) REFERENCES `code_repositories`(`id`) ON DELETE CASCADE,
	CONSTRAINT `fk_code_ci_pipelines_updated_by_users_id_fk` FOREIGN KEY (`updated_by`) REFERENCES `users`(`id`) ON DELETE SET NULL
);
--> statement-breakpoint
CREATE TABLE `code_ci_secrets` (
	`id` text PRIMARY KEY,
	`created_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	`project_id` integer NOT NULL,
	`name` text NOT NULL,
	`sealed_value` text NOT NULL,
	`key_version` integer DEFAULT 1 NOT NULL,
	`protected_only` integer DEFAULT true NOT NULL,
	`updated_by` text,
	CONSTRAINT `fk_code_ci_secrets_project_id_projects_id_fk` FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON DELETE CASCADE,
	CONSTRAINT `fk_code_ci_secrets_updated_by_users_id_fk` FOREIGN KEY (`updated_by`) REFERENCES `users`(`id`) ON DELETE SET NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `code_ci_pipelines_repository_id_slug_idx` ON `code_ci_pipelines` (`repository_id`,`slug`);--> statement-breakpoint
CREATE INDEX `code_ci_pipelines_project_id_repository_id_idx` ON `code_ci_pipelines` (`project_id`,`repository_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `code_ci_secrets_project_id_name_idx` ON `code_ci_secrets` (`project_id`,`name`);