CREATE TABLE `code_deliveries` (
	`id` text PRIMARY KEY,
	`code_provider` text NOT NULL,
	`hook_id` text NOT NULL,
	`delivery_key` text NOT NULL,
	`event` text NOT NULL,
	`action` text,
	`project_id` integer,
	`repository_id` integer,
	`status` text NOT NULL,
	`attempts` integer NOT NULL,
	`last_error` text,
	`payload` text,
	`received_at` text NOT NULL,
	`handled_at` text
);
--> statement-breakpoint
CREATE UNIQUE INDEX `code_deliveries_code_provider_hook_id_delivery_key_idx` ON `code_deliveries` (`code_provider`,`hook_id`,`delivery_key`);--> statement-breakpoint
CREATE INDEX `code_deliveries_status_received_at_idx` ON `code_deliveries` (`status`,`received_at`);--> statement-breakpoint
CREATE INDEX `code_deliveries_received_at_idx` ON `code_deliveries` (`received_at`);