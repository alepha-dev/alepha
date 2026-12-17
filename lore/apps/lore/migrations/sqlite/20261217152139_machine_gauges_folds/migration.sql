-- Clear pre-fold rows (#Q5311): raw switches from 1h to 1m buckets and
-- gauge columns move from single sum values to *_sum/*_min/*_max folds;
-- keeping old rows would leave stale *_samples counts paired with NULL sums.
DELETE FROM `analytics_machine_gauges_raw`;--> statement-breakpoint
DELETE FROM `analytics_machine_gauges_rolled`;--> statement-breakpoint
CREATE TABLE `analytics_machine_gauges_1h` (
	`time_bucket` text NOT NULL,
	`machine_id` text NOT NULL,
	`cpu_sum` real,
	`cpu_min` real,
	`cpu_max` real,
	`cpu_samples` real NOT NULL,
	`memory_sum` real,
	`memory_min` real,
	`memory_max` real,
	`memory_used_sum` real,
	`memory_used_min` real,
	`memory_used_max` real,
	`memory_total_sum` real,
	`memory_total_min` real,
	`memory_total_max` real,
	`memory_samples` real NOT NULL,
	`disk_sum` real,
	`disk_min` real,
	`disk_max` real,
	`disk_used_sum` real,
	`disk_used_min` real,
	`disk_used_max` real,
	`disk_total_sum` real,
	`disk_total_min` real,
	`disk_total_max` real,
	`disk_samples` real NOT NULL,
	`load1_sum` real,
	`load1_min` real,
	`load1_max` real,
	`load5_sum` real,
	`load5_min` real,
	`load5_max` real,
	`load15_sum` real,
	`load15_min` real,
	`load15_max` real,
	`load_samples` real NOT NULL,
	`swap_used_sum` real,
	`swap_used_min` real,
	`swap_used_max` real,
	`swap_total_sum` real,
	`swap_total_min` real,
	`swap_total_max` real,
	`swap_samples` real NOT NULL,
	CONSTRAINT `fk_analytics_machine_gauges_1h_machine_id_machines_id_fk` FOREIGN KEY (`machine_id`) REFERENCES `machines`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
ALTER TABLE `analytics_machine_gauges_raw` ADD `cpu_sum` real;--> statement-breakpoint
ALTER TABLE `analytics_machine_gauges_raw` ADD `cpu_min` real;--> statement-breakpoint
ALTER TABLE `analytics_machine_gauges_raw` ADD `cpu_max` real;--> statement-breakpoint
ALTER TABLE `analytics_machine_gauges_raw` ADD `memory_sum` real;--> statement-breakpoint
ALTER TABLE `analytics_machine_gauges_raw` ADD `memory_min` real;--> statement-breakpoint
ALTER TABLE `analytics_machine_gauges_raw` ADD `memory_max` real;--> statement-breakpoint
ALTER TABLE `analytics_machine_gauges_raw` ADD `memory_used_sum` real;--> statement-breakpoint
ALTER TABLE `analytics_machine_gauges_raw` ADD `memory_used_min` real;--> statement-breakpoint
ALTER TABLE `analytics_machine_gauges_raw` ADD `memory_used_max` real;--> statement-breakpoint
ALTER TABLE `analytics_machine_gauges_raw` ADD `memory_total_sum` real;--> statement-breakpoint
ALTER TABLE `analytics_machine_gauges_raw` ADD `memory_total_min` real;--> statement-breakpoint
ALTER TABLE `analytics_machine_gauges_raw` ADD `memory_total_max` real;--> statement-breakpoint
ALTER TABLE `analytics_machine_gauges_raw` ADD `disk_sum` real;--> statement-breakpoint
ALTER TABLE `analytics_machine_gauges_raw` ADD `disk_min` real;--> statement-breakpoint
ALTER TABLE `analytics_machine_gauges_raw` ADD `disk_max` real;--> statement-breakpoint
ALTER TABLE `analytics_machine_gauges_raw` ADD `disk_used_sum` real;--> statement-breakpoint
ALTER TABLE `analytics_machine_gauges_raw` ADD `disk_used_min` real;--> statement-breakpoint
ALTER TABLE `analytics_machine_gauges_raw` ADD `disk_used_max` real;--> statement-breakpoint
ALTER TABLE `analytics_machine_gauges_raw` ADD `disk_total_sum` real;--> statement-breakpoint
ALTER TABLE `analytics_machine_gauges_raw` ADD `disk_total_min` real;--> statement-breakpoint
ALTER TABLE `analytics_machine_gauges_raw` ADD `disk_total_max` real;--> statement-breakpoint
ALTER TABLE `analytics_machine_gauges_raw` ADD `load1_sum` real;--> statement-breakpoint
ALTER TABLE `analytics_machine_gauges_raw` ADD `load1_min` real;--> statement-breakpoint
ALTER TABLE `analytics_machine_gauges_raw` ADD `load1_max` real;--> statement-breakpoint
ALTER TABLE `analytics_machine_gauges_raw` ADD `load5_sum` real;--> statement-breakpoint
ALTER TABLE `analytics_machine_gauges_raw` ADD `load5_min` real;--> statement-breakpoint
ALTER TABLE `analytics_machine_gauges_raw` ADD `load5_max` real;--> statement-breakpoint
ALTER TABLE `analytics_machine_gauges_raw` ADD `load15_sum` real;--> statement-breakpoint
ALTER TABLE `analytics_machine_gauges_raw` ADD `load15_min` real;--> statement-breakpoint
ALTER TABLE `analytics_machine_gauges_raw` ADD `load15_max` real;--> statement-breakpoint
ALTER TABLE `analytics_machine_gauges_raw` ADD `swap_used_sum` real;--> statement-breakpoint
ALTER TABLE `analytics_machine_gauges_raw` ADD `swap_used_min` real;--> statement-breakpoint
ALTER TABLE `analytics_machine_gauges_raw` ADD `swap_used_max` real;--> statement-breakpoint
ALTER TABLE `analytics_machine_gauges_raw` ADD `swap_total_sum` real;--> statement-breakpoint
ALTER TABLE `analytics_machine_gauges_raw` ADD `swap_total_min` real;--> statement-breakpoint
ALTER TABLE `analytics_machine_gauges_raw` ADD `swap_total_max` real;--> statement-breakpoint
ALTER TABLE `analytics_machine_gauges_rolled` ADD `cpu_sum` real;--> statement-breakpoint
ALTER TABLE `analytics_machine_gauges_rolled` ADD `cpu_min` real;--> statement-breakpoint
ALTER TABLE `analytics_machine_gauges_rolled` ADD `cpu_max` real;--> statement-breakpoint
ALTER TABLE `analytics_machine_gauges_rolled` ADD `memory_sum` real;--> statement-breakpoint
ALTER TABLE `analytics_machine_gauges_rolled` ADD `memory_min` real;--> statement-breakpoint
ALTER TABLE `analytics_machine_gauges_rolled` ADD `memory_max` real;--> statement-breakpoint
ALTER TABLE `analytics_machine_gauges_rolled` ADD `memory_used_sum` real;--> statement-breakpoint
ALTER TABLE `analytics_machine_gauges_rolled` ADD `memory_used_min` real;--> statement-breakpoint
ALTER TABLE `analytics_machine_gauges_rolled` ADD `memory_used_max` real;--> statement-breakpoint
ALTER TABLE `analytics_machine_gauges_rolled` ADD `memory_total_sum` real;--> statement-breakpoint
ALTER TABLE `analytics_machine_gauges_rolled` ADD `memory_total_min` real;--> statement-breakpoint
ALTER TABLE `analytics_machine_gauges_rolled` ADD `memory_total_max` real;--> statement-breakpoint
ALTER TABLE `analytics_machine_gauges_rolled` ADD `disk_sum` real;--> statement-breakpoint
ALTER TABLE `analytics_machine_gauges_rolled` ADD `disk_min` real;--> statement-breakpoint
ALTER TABLE `analytics_machine_gauges_rolled` ADD `disk_max` real;--> statement-breakpoint
ALTER TABLE `analytics_machine_gauges_rolled` ADD `disk_used_sum` real;--> statement-breakpoint
ALTER TABLE `analytics_machine_gauges_rolled` ADD `disk_used_min` real;--> statement-breakpoint
ALTER TABLE `analytics_machine_gauges_rolled` ADD `disk_used_max` real;--> statement-breakpoint
ALTER TABLE `analytics_machine_gauges_rolled` ADD `disk_total_sum` real;--> statement-breakpoint
ALTER TABLE `analytics_machine_gauges_rolled` ADD `disk_total_min` real;--> statement-breakpoint
ALTER TABLE `analytics_machine_gauges_rolled` ADD `disk_total_max` real;--> statement-breakpoint
ALTER TABLE `analytics_machine_gauges_rolled` ADD `load1_sum` real;--> statement-breakpoint
ALTER TABLE `analytics_machine_gauges_rolled` ADD `load1_min` real;--> statement-breakpoint
ALTER TABLE `analytics_machine_gauges_rolled` ADD `load1_max` real;--> statement-breakpoint
ALTER TABLE `analytics_machine_gauges_rolled` ADD `load5_sum` real;--> statement-breakpoint
ALTER TABLE `analytics_machine_gauges_rolled` ADD `load5_min` real;--> statement-breakpoint
ALTER TABLE `analytics_machine_gauges_rolled` ADD `load5_max` real;--> statement-breakpoint
ALTER TABLE `analytics_machine_gauges_rolled` ADD `load15_sum` real;--> statement-breakpoint
ALTER TABLE `analytics_machine_gauges_rolled` ADD `load15_min` real;--> statement-breakpoint
ALTER TABLE `analytics_machine_gauges_rolled` ADD `load15_max` real;--> statement-breakpoint
ALTER TABLE `analytics_machine_gauges_rolled` ADD `swap_used_sum` real;--> statement-breakpoint
ALTER TABLE `analytics_machine_gauges_rolled` ADD `swap_used_min` real;--> statement-breakpoint
ALTER TABLE `analytics_machine_gauges_rolled` ADD `swap_used_max` real;--> statement-breakpoint
ALTER TABLE `analytics_machine_gauges_rolled` ADD `swap_total_sum` real;--> statement-breakpoint
ALTER TABLE `analytics_machine_gauges_rolled` ADD `swap_total_min` real;--> statement-breakpoint
ALTER TABLE `analytics_machine_gauges_rolled` ADD `swap_total_max` real;--> statement-breakpoint
CREATE UNIQUE INDEX `analytics_machine_gauges_1h_time_bucket_machine_id_idx` ON `analytics_machine_gauges_1h` (`time_bucket`,`machine_id`);--> statement-breakpoint
ALTER TABLE `analytics_machine_gauges_raw` DROP COLUMN `cpu`;--> statement-breakpoint
ALTER TABLE `analytics_machine_gauges_raw` DROP COLUMN `memory`;--> statement-breakpoint
ALTER TABLE `analytics_machine_gauges_raw` DROP COLUMN `memory_used`;--> statement-breakpoint
ALTER TABLE `analytics_machine_gauges_raw` DROP COLUMN `memory_total`;--> statement-breakpoint
ALTER TABLE `analytics_machine_gauges_raw` DROP COLUMN `disk`;--> statement-breakpoint
ALTER TABLE `analytics_machine_gauges_raw` DROP COLUMN `disk_used`;--> statement-breakpoint
ALTER TABLE `analytics_machine_gauges_raw` DROP COLUMN `disk_total`;--> statement-breakpoint
ALTER TABLE `analytics_machine_gauges_raw` DROP COLUMN `load1`;--> statement-breakpoint
ALTER TABLE `analytics_machine_gauges_raw` DROP COLUMN `load5`;--> statement-breakpoint
ALTER TABLE `analytics_machine_gauges_raw` DROP COLUMN `load15`;--> statement-breakpoint
ALTER TABLE `analytics_machine_gauges_raw` DROP COLUMN `swap_used`;--> statement-breakpoint
ALTER TABLE `analytics_machine_gauges_raw` DROP COLUMN `swap_total`;--> statement-breakpoint
ALTER TABLE `analytics_machine_gauges_rolled` DROP COLUMN `cpu`;--> statement-breakpoint
ALTER TABLE `analytics_machine_gauges_rolled` DROP COLUMN `memory`;--> statement-breakpoint
ALTER TABLE `analytics_machine_gauges_rolled` DROP COLUMN `memory_used`;--> statement-breakpoint
ALTER TABLE `analytics_machine_gauges_rolled` DROP COLUMN `memory_total`;--> statement-breakpoint
ALTER TABLE `analytics_machine_gauges_rolled` DROP COLUMN `disk`;--> statement-breakpoint
ALTER TABLE `analytics_machine_gauges_rolled` DROP COLUMN `disk_used`;--> statement-breakpoint
ALTER TABLE `analytics_machine_gauges_rolled` DROP COLUMN `disk_total`;--> statement-breakpoint
ALTER TABLE `analytics_machine_gauges_rolled` DROP COLUMN `load1`;--> statement-breakpoint
ALTER TABLE `analytics_machine_gauges_rolled` DROP COLUMN `load5`;--> statement-breakpoint
ALTER TABLE `analytics_machine_gauges_rolled` DROP COLUMN `load15`;--> statement-breakpoint
ALTER TABLE `analytics_machine_gauges_rolled` DROP COLUMN `swap_used`;--> statement-breakpoint
ALTER TABLE `analytics_machine_gauges_rolled` DROP COLUMN `swap_total`;