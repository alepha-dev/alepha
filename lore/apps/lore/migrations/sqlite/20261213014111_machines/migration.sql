-- Machines (#Q4945, epic #E205): the tables of the TypeScript Bay, and a
-- nullable machine_id beside every host_id it succeeds. Additive: new
-- tables and nullable columns, no rebuild, nothing in hosts touched.
CREATE TABLE `machine_commands` (
	`id` text PRIMARY KEY,
	`created_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	`machine_id` text NOT NULL,
	`kind` text NOT NULL,
	`status` text DEFAULT 'pending' NOT NULL,
	`payload` text NOT NULL,
	`requested_by` text,
	`timeout_seconds` integer NOT NULL,
	`sent_at` text,
	`running_at` text,
	`finished_at` text,
	`step` text,
	`reason` text,
	`result_file_id` text,
	CONSTRAINT `fk_machine_commands_machine_id_machines_id_fk` FOREIGN KEY (`machine_id`) REFERENCES `machines`(`id`) ON DELETE CASCADE,
	CONSTRAINT `fk_machine_commands_requested_by_users_id_fk` FOREIGN KEY (`requested_by`) REFERENCES `users`(`id`) ON DELETE SET NULL
);
--> statement-breakpoint
CREATE TABLE `machine_events` (
	`id` text PRIMARY KEY,
	`created_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	`machine_id` text NOT NULL,
	`event_id` text NOT NULL,
	`kind` text NOT NULL,
	`at` text NOT NULL,
	`data` text,
	CONSTRAINT `fk_machine_events_machine_id_machines_id_fk` FOREIGN KEY (`machine_id`) REFERENCES `machines`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE TABLE `machine_inventories` (
	`id` text PRIMARY KEY,
	`created_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	`machine_id` text NOT NULL,
	`at` text NOT NULL,
	`data` text NOT NULL,
	CONSTRAINT `fk_machine_inventories_machine_id_machines_id_fk` FOREIGN KEY (`machine_id`) REFERENCES `machines`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE TABLE `machine_projects` (
	`id` integer PRIMARY KEY AUTOINCREMENT,
	`created_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	`machine_id` text NOT NULL,
	`project_id` integer NOT NULL,
	`created_by` text,
	CONSTRAINT `fk_machine_projects_machine_id_machines_id_fk` FOREIGN KEY (`machine_id`) REFERENCES `machines`(`id`) ON DELETE CASCADE,
	CONSTRAINT `fk_machine_projects_project_id_projects_id_fk` FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON DELETE CASCADE,
	CONSTRAINT `fk_machine_projects_created_by_users_id_fk` FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON DELETE SET NULL
);
--> statement-breakpoint
CREATE TABLE `machine_stats` (
	`id` text PRIMARY KEY,
	`created_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	`machine_id` text NOT NULL,
	`at` text NOT NULL,
	`gauges` text NOT NULL,
	CONSTRAINT `fk_machine_stats_machine_id_machines_id_fk` FOREIGN KEY (`machine_id`) REFERENCES `machines`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE TABLE `machines` (
	`id` text PRIMARY KEY,
	`created_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	`project_id` integer NOT NULL,
	`created_by` text,
	`slug` text NOT NULL,
	`label` text,
	`secret_hash` text,
	`secret_prefix` text,
	`enrolment_hash` text,
	`enrolment_expires_at` text,
	`connected_at` text,
	`disconnected_at` text,
	`connection_id` text,
	`last_seen_at` text,
	`public_ip` text,
	`version` text,
	`platform` text,
	`arch` text,
	`modules` text,
	`config` text,
	`config_secrets` text,
	`config_revision` integer,
	`config_ack_revision` integer,
	`config_error` text,
	`offline_since` text,
	`expires_at` text,
	CONSTRAINT `fk_machines_project_id_projects_id_fk` FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON DELETE RESTRICT,
	CONSTRAINT `fk_machines_created_by_users_id_fk` FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON DELETE SET NULL
);
--> statement-breakpoint
ALTER TABLE `app_instances` ADD `machine_id` text REFERENCES machines(id) ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE `chat_sessions` ADD `machine_id` text;--> statement-breakpoint
ALTER TABLE `host_jobs` ADD `machine_id` text;--> statement-breakpoint
ALTER TABLE `projects` ADD `default_machine_id` text;--> statement-breakpoint
ALTER TABLE `projects` ADD `default_deploy_machine_id` text;--> statement-breakpoint
ALTER TABLE `stack_environments` ADD `machine_id` text REFERENCES machines(id) ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE `stacks` ADD `machine_id` text REFERENCES machines(id) ON DELETE SET NULL;--> statement-breakpoint
CREATE INDEX `machine_commands_machine_id_status_idx` ON `machine_commands` (`machine_id`,`status`);--> statement-breakpoint
CREATE INDEX `machine_commands_machine_id_created_at_idx` ON `machine_commands` (`machine_id`,`created_at`);--> statement-breakpoint
CREATE UNIQUE INDEX `machine_events_machine_id_event_id_idx` ON `machine_events` (`machine_id`,`event_id`);--> statement-breakpoint
CREATE INDEX `machine_events_machine_id_at_idx` ON `machine_events` (`machine_id`,`at`);--> statement-breakpoint
CREATE UNIQUE INDEX `machine_inventories_machine_id_idx` ON `machine_inventories` (`machine_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `machine_projects_machine_id_project_id_idx` ON `machine_projects` (`machine_id`,`project_id`);--> statement-breakpoint
CREATE INDEX `machine_projects_project_id_idx` ON `machine_projects` (`project_id`);--> statement-breakpoint
CREATE INDEX `machine_stats_machine_id_at_idx` ON `machine_stats` (`machine_id`,`at`);--> statement-breakpoint
CREATE UNIQUE INDEX `machines_project_id_slug_idx` ON `machines` (`project_id`,`slug`);--> statement-breakpoint
CREATE UNIQUE INDEX `machines_secret_hash_idx` ON `machines` (`secret_hash`);--> statement-breakpoint
CREATE UNIQUE INDEX `machines_enrolment_hash_idx` ON `machines` (`enrolment_hash`);