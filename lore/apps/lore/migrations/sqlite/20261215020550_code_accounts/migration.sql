-- Code accounts (#E208, #Q4969): a repository and a pull request are keyed
-- by their forge, so a GitLab project and a GitHub repository sharing a
-- numeric id never meet.
--
-- `pull_requests` has children (`landing_batches` SET NULL,
-- `landing_batch_sources` CASCADE): it is never rebuilt. Its columns change
-- in place: two ADDs with constant defaults, `github_id` copied into a
-- nullable `external_id` then dropped (no index or key names it), and the
-- unique key swapped.
ALTER TABLE `pull_requests` ADD `code_provider` text DEFAULT 'github' NOT NULL;--> statement-breakpoint
ALTER TABLE `pull_requests` ADD `base_url` text DEFAULT 'https://github.com' NOT NULL;--> statement-breakpoint
ALTER TABLE `pull_requests` ADD `external_id` integer;--> statement-breakpoint
UPDATE `pull_requests` SET `external_id` = `github_id`;--> statement-breakpoint
ALTER TABLE `pull_requests` DROP COLUMN `github_id`;--> statement-breakpoint
DROP INDEX `pull_requests_repository_id_number_idx`;--> statement-breakpoint
CREATE UNIQUE INDEX `pull_requests_code_provider_base_url_repository_id_number_idx` ON `pull_requests` (`code_provider`,`base_url`,`repository_id`,`number`);--> statement-breakpoint
ALTER TABLE `projects` ADD `repository_provider` text;--> statement-breakpoint
UPDATE `projects` SET `repository_provider` = 'github' WHERE `id` IN (SELECT `project_id` FROM `project_repositories` WHERE `disconnected_at` IS NULL);--> statement-breakpoint
-- `project_repositories` is a leaf (nothing references it): rebuilt, since
-- SQLite cannot drop NOT NULL from `installation_id` in place. Every row
-- written before is GitHub's.
PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_project_repositories` (
	`id` text PRIMARY KEY,
	`project_id` integer NOT NULL,
	`installation_id` integer,
	`code_account_id` text,
	`code_provider` text DEFAULT 'github' NOT NULL,
	`base_url` text DEFAULT 'https://github.com' NOT NULL,
	`repository_id` integer NOT NULL,
	`owner` text NOT NULL,
	`name` text NOT NULL,
	`full_path` text NOT NULL,
	`default_branch` text NOT NULL,
	`former_names` text,
	`connected_by` text,
	`connected_by_github_id` integer,
	`connected_at` text NOT NULL,
	`hook_id` text,
	`webhook_secret_hash` text,
	`disconnected_at` text,
	`disconnect_reason` text,
	`created_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	CONSTRAINT `fk_project_repositories_project_id_projects_id_fk` FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON DELETE CASCADE,
	CONSTRAINT `fk_project_repositories_code_account_id_accounts_id_fk` FOREIGN KEY (`code_account_id`) REFERENCES `accounts`(`id`) ON DELETE SET NULL,
	CONSTRAINT `fk_project_repositories_connected_by_users_id_fk` FOREIGN KEY (`connected_by`) REFERENCES `users`(`id`) ON DELETE SET NULL
);
--> statement-breakpoint
INSERT INTO `__new_project_repositories`(`id`, `project_id`, `installation_id`, `code_provider`, `base_url`, `repository_id`, `owner`, `name`, `full_path`, `default_branch`, `former_names`, `connected_by`, `connected_by_github_id`, `connected_at`, `disconnected_at`, `disconnect_reason`, `created_at`, `updated_at`) SELECT `id`, `project_id`, `installation_id`, 'github', 'https://github.com', `repository_id`, `owner`, `name`, `owner` || '/' || `name`, `default_branch`, `former_names`, `connected_by`, `connected_by_github_id`, `connected_at`, `disconnected_at`, `disconnect_reason`, `created_at`, `updated_at` FROM `project_repositories`;--> statement-breakpoint
-- alepha-allow-drop-table: #Q4969, the leaf rebuild of project_repositories (no table references it) that makes installation_id nullable and keys it by forge; every row is copied
DROP TABLE `project_repositories`;--> statement-breakpoint
ALTER TABLE `__new_project_repositories` RENAME TO `project_repositories`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE UNIQUE INDEX `project_repositories_project_id_idx` ON `project_repositories` (`project_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `project_repositories_code_provider_base_url_repository_id_idx` ON `project_repositories` (`code_provider`,`base_url`,`repository_id`);--> statement-breakpoint
CREATE INDEX `project_repositories_installation_id_idx` ON `project_repositories` (`installation_id`);--> statement-breakpoint
CREATE INDEX `project_repositories_code_account_id_idx` ON `project_repositories` (`code_account_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `project_repositories_hook_id_idx` ON `project_repositories` (`hook_id`);