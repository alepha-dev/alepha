-- Accounts (#E206, folio #F1596): every external provider's credential a
-- project holds, by capability, beside the agent accounts and Cloudflare
-- hosts they replace (both stay until #E207). Additive: two new tables, no
-- rebuild. Stored ranks and API keys are never reseeded, so the account
-- permissions are mapped from what each one holds (review decision 12):
-- account:read from agent_account:read or host:read, account:manage from
-- agent_account:manage or host:create/update/delete, account:lend from
-- agent_account:manage (today's lending permission) or host:lend. Safe to
-- run twice.
CREATE TABLE `account_projects` (
	`id` integer PRIMARY KEY AUTOINCREMENT,
	`created_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	`account_id` text NOT NULL,
	`project_id` integer NOT NULL,
	`created_by` text,
	`capabilities` text,
	`default_for` text DEFAULT '[]' NOT NULL,
	CONSTRAINT `fk_account_projects_account_id_accounts_id_fk` FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON DELETE CASCADE,
	CONSTRAINT `fk_account_projects_project_id_projects_id_fk` FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON DELETE CASCADE,
	CONSTRAINT `fk_account_projects_created_by_users_id_fk` FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON DELETE SET NULL
);
--> statement-breakpoint
CREATE TABLE `accounts` (
	`id` text PRIMARY KEY,
	`created_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	`project_id` integer NOT NULL,
	`created_by` text,
	`name` text NOT NULL,
	`provider` text NOT NULL,
	`capabilities` text NOT NULL,
	`config` text DEFAULT '{}' NOT NULL,
	`secret` text,
	`secret_key_version` integer,
	`hint` text,
	`status` text DEFAULT 'active' NOT NULL,
	`status_message` text,
	`expires_at` text,
	`last_verified_at` text,
	`last_used_at` text,
	`revoked_at` text,
	CONSTRAINT `fk_accounts_project_id_projects_id_fk` FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON DELETE CASCADE,
	CONSTRAINT `fk_accounts_created_by_users_id_fk` FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON DELETE SET NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `account_projects_account_id_project_id_idx` ON `account_projects` (`account_id`,`project_id`);--> statement-breakpoint
CREATE INDEX `account_projects_project_id_idx` ON `account_projects` (`project_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `accounts_project_id_name_idx` ON `accounts` (`project_id`,`name`);--> statement-breakpoint
UPDATE `organization_ranks` SET `permissions` = json_insert(`permissions`, '$[#]', 'account:read')
WHERE (EXISTS (SELECT 1 FROM json_each(`permissions`) WHERE value = 'agent_account:read') OR EXISTS (SELECT 1 FROM json_each(`permissions`) WHERE value = 'host:read'))
  AND NOT EXISTS (SELECT 1 FROM json_each(`permissions`) WHERE value = 'account:read');--> statement-breakpoint
UPDATE `organization_ranks` SET `permissions` = json_insert(`permissions`, '$[#]', 'account:manage')
WHERE (EXISTS (SELECT 1 FROM json_each(`permissions`) WHERE value = 'agent_account:manage') OR EXISTS (SELECT 1 FROM json_each(`permissions`) WHERE value = 'host:create') OR EXISTS (SELECT 1 FROM json_each(`permissions`) WHERE value = 'host:update') OR EXISTS (SELECT 1 FROM json_each(`permissions`) WHERE value = 'host:delete'))
  AND NOT EXISTS (SELECT 1 FROM json_each(`permissions`) WHERE value = 'account:manage');--> statement-breakpoint
UPDATE `organization_ranks` SET `permissions` = json_insert(`permissions`, '$[#]', 'account:lend')
WHERE (EXISTS (SELECT 1 FROM json_each(`permissions`) WHERE value = 'agent_account:manage') OR EXISTS (SELECT 1 FROM json_each(`permissions`) WHERE value = 'host:lend'))
  AND NOT EXISTS (SELECT 1 FROM json_each(`permissions`) WHERE value = 'account:lend');--> statement-breakpoint
UPDATE `api_keys` SET `permissions` = json_insert(`permissions`, '$[#]', 'account:read')
WHERE (EXISTS (SELECT 1 FROM json_each(`permissions`) WHERE value = 'agent_account:read') OR EXISTS (SELECT 1 FROM json_each(`permissions`) WHERE value = 'host:read'))
  AND NOT EXISTS (SELECT 1 FROM json_each(`permissions`) WHERE value = 'account:read');--> statement-breakpoint
UPDATE `api_keys` SET `permissions` = json_insert(`permissions`, '$[#]', 'account:manage')
WHERE (EXISTS (SELECT 1 FROM json_each(`permissions`) WHERE value = 'agent_account:manage') OR EXISTS (SELECT 1 FROM json_each(`permissions`) WHERE value = 'host:create') OR EXISTS (SELECT 1 FROM json_each(`permissions`) WHERE value = 'host:update') OR EXISTS (SELECT 1 FROM json_each(`permissions`) WHERE value = 'host:delete'))
  AND NOT EXISTS (SELECT 1 FROM json_each(`permissions`) WHERE value = 'account:manage');--> statement-breakpoint
UPDATE `api_keys` SET `permissions` = json_insert(`permissions`, '$[#]', 'account:lend')
WHERE (EXISTS (SELECT 1 FROM json_each(`permissions`) WHERE value = 'agent_account:manage') OR EXISTS (SELECT 1 FROM json_each(`permissions`) WHERE value = 'host:lend'))
  AND NOT EXISTS (SELECT 1 FROM json_each(`permissions`) WHERE value = 'account:lend');
