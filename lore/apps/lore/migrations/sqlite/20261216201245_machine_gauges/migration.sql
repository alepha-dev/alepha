CREATE TABLE `analytics_machine_gauges_raw` (
	`time_bucket` text NOT NULL,
	`machine_id` text NOT NULL,
	`cpu` real NOT NULL,
	`cpu_samples` real NOT NULL,
	`memory` real NOT NULL,
	`memory_used` real NOT NULL,
	`memory_total` real NOT NULL,
	`memory_samples` real NOT NULL,
	`disk` real NOT NULL,
	`disk_used` real NOT NULL,
	`disk_total` real NOT NULL,
	`disk_samples` real NOT NULL,
	`load1` real NOT NULL,
	`load5` real NOT NULL,
	`load15` real NOT NULL,
	`load_samples` real NOT NULL,
	`swap_used` real NOT NULL,
	`swap_total` real NOT NULL,
	`swap_samples` real NOT NULL,
	CONSTRAINT `fk_analytics_machine_gauges_raw_machine_id_machines_id_fk` FOREIGN KEY (`machine_id`) REFERENCES `machines`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE TABLE `analytics_machine_gauges_rolled` (
	`time_bucket` text NOT NULL,
	`machine_id` text NOT NULL,
	`cpu` real NOT NULL,
	`cpu_samples` real NOT NULL,
	`memory` real NOT NULL,
	`memory_used` real NOT NULL,
	`memory_total` real NOT NULL,
	`memory_samples` real NOT NULL,
	`disk` real NOT NULL,
	`disk_used` real NOT NULL,
	`disk_total` real NOT NULL,
	`disk_samples` real NOT NULL,
	`load1` real NOT NULL,
	`load5` real NOT NULL,
	`load15` real NOT NULL,
	`load_samples` real NOT NULL,
	`swap_used` real NOT NULL,
	`swap_total` real NOT NULL,
	`swap_samples` real NOT NULL,
	CONSTRAINT `fk_analytics_machine_gauges_rolled_machine_id_machines_id_fk` FOREIGN KEY (`machine_id`) REFERENCES `machines`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
ALTER TABLE `machines` ADD `gauges` text;--> statement-breakpoint
ALTER TABLE `machines` ADD `gauges_at` text;--> statement-breakpoint
DROP INDEX `machine_stat_hours_machine_id_hour_idx`;--> statement-breakpoint
DROP INDEX `machine_stats_machine_id_at_idx`;--> statement-breakpoint
CREATE UNIQUE INDEX `analytics_machine_gauges_raw_time_bucket_machine_id_idx` ON `analytics_machine_gauges_raw` (`time_bucket`,`machine_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `analytics_machine_gauges_rolled_time_bucket_machine_id_idx` ON `analytics_machine_gauges_rolled` (`time_bucket`,`machine_id`);--> statement-breakpoint
-- alepha-allow-drop-table: a leaf (#Q5310): its machine's hourly roll-up moved to the machine_gauges dataset, and losing the old history is accepted (pre-v1)
DROP TABLE `machine_stat_hours`;--> statement-breakpoint
-- alepha-allow-drop-table: a leaf (#Q5310): the raw frames moved to the machine_gauges dataset and the current reading to machines.gauges; losing the old history is accepted (pre-v1)
DROP TABLE `machine_stats`;--> statement-breakpoint
ALTER TABLE `hosts` DROP COLUMN `collect_series`;