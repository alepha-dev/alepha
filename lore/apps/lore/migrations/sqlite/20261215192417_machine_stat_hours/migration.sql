CREATE TABLE `machine_stat_hours` (
	`id` text PRIMARY KEY,
	`created_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	`machine_id` text NOT NULL,
	`hour` text NOT NULL,
	`count` integer NOT NULL,
	`gauges` text NOT NULL,
	CONSTRAINT `fk_machine_stat_hours_machine_id_machines_id_fk` FOREIGN KEY (`machine_id`) REFERENCES `machines`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE UNIQUE INDEX `machine_stat_hours_machine_id_hour_idx` ON `machine_stat_hours` (`machine_id`,`hour`);