ALTER TABLE `machines` ADD `notified_expired_at` text;--> statement-breakpoint
ALTER TABLE `machines` ADD `alert_disk_percent` integer;--> statement-breakpoint
ALTER TABLE `machines` ADD `alert_memory_percent` integer;--> statement-breakpoint
ALTER TABLE `machines` ADD `resource_alerts` text;