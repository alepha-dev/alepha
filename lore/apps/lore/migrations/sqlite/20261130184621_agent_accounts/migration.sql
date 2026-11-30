-- Agent accounts (#Q4635, epic #E187): `agent_account:read` reaches the stored
-- ranks and API keys that hold `host:read`, and `agent_account:manage` the
-- ones that hold `host:update` (review decision of 2026-11-30): stored rows
-- are never reseeded.
CREATE TABLE `agent_account_projects` (
	`id` integer PRIMARY KEY AUTOINCREMENT,
	`created_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	`account_id` text NOT NULL,
	`project_id` integer NOT NULL,
	`created_by` text,
	CONSTRAINT `fk_agent_account_projects_account_id_agent_accounts_id_fk` FOREIGN KEY (`account_id`) REFERENCES `agent_accounts`(`id`) ON DELETE CASCADE,
	CONSTRAINT `fk_agent_account_projects_project_id_projects_id_fk` FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON DELETE CASCADE,
	CONSTRAINT `fk_agent_account_projects_created_by_users_id_fk` FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON DELETE SET NULL
);
--> statement-breakpoint
CREATE TABLE `agent_accounts` (
	`id` text PRIMARY KEY,
	`created_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	`project_id` integer NOT NULL,
	`created_by` text,
	`name` text NOT NULL,
	`agent` text NOT NULL,
	`kind` text NOT NULL,
	`secret` text NOT NULL,
	`secret_key_version` integer NOT NULL,
	`hint` text NOT NULL,
	`last_used_at` text,
	`revoked_at` text,
	CONSTRAINT `fk_agent_accounts_project_id_projects_id_fk` FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON DELETE CASCADE,
	CONSTRAINT `fk_agent_accounts_created_by_users_id_fk` FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON DELETE SET NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `agent_account_projects_account_id_project_id_idx` ON `agent_account_projects` (`account_id`,`project_id`);--> statement-breakpoint
CREATE INDEX `agent_account_projects_project_id_idx` ON `agent_account_projects` (`project_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `agent_accounts_project_id_name_idx` ON `agent_accounts` (`project_id`,`name`);--> statement-breakpoint
UPDATE `organization_ranks` SET `permissions` = json_insert(`permissions`, '$[#]', 'agent_account:read')
WHERE (EXISTS (SELECT 1 FROM json_each(`permissions`) WHERE value = 'host:read'))
  AND NOT EXISTS (SELECT 1 FROM json_each(`permissions`) WHERE value = 'agent_account:read');--> statement-breakpoint
UPDATE `organization_ranks` SET `permissions` = json_insert(`permissions`, '$[#]', 'agent_account:manage')
WHERE (EXISTS (SELECT 1 FROM json_each(`permissions`) WHERE value = 'host:update'))
  AND NOT EXISTS (SELECT 1 FROM json_each(`permissions`) WHERE value = 'agent_account:manage');--> statement-breakpoint
UPDATE `api_keys` SET `permissions` = json_insert(`permissions`, '$[#]', 'agent_account:read')
WHERE (EXISTS (SELECT 1 FROM json_each(`permissions`) WHERE value = 'host:read'))
  AND NOT EXISTS (SELECT 1 FROM json_each(`permissions`) WHERE value = 'agent_account:read');--> statement-breakpoint
UPDATE `api_keys` SET `permissions` = json_insert(`permissions`, '$[#]', 'agent_account:manage')
WHERE (EXISTS (SELECT 1 FROM json_each(`permissions`) WHERE value = 'host:update'))
  AND NOT EXISTS (SELECT 1 FROM json_each(`permissions`) WHERE value = 'agent_account:manage');
