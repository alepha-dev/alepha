CREATE TABLE `notification_devices` (
	`id` text PRIMARY KEY,
	`created_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	`user_id` text NOT NULL,
	`token` text NOT NULL,
	`platform` text NOT NULL,
	`device_id` text,
	`app_version` text,
	`last_seen_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `notification_devices_token_idx` ON `notification_devices` (`token`);--> statement-breakpoint
CREATE INDEX `notification_devices_user_id_idx` ON `notification_devices` (`user_id`);