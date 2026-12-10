CREATE TABLE `front_door_dns_records` (
	`id` text PRIMARY KEY,
	`created_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	`host_id` text NOT NULL,
	`hostname` text NOT NULL,
	`zone_id` text NOT NULL,
	`record_id` text NOT NULL,
	`previous` text,
	CONSTRAINT `fk_front_door_dns_records_host_id_hosts_id_fk` FOREIGN KEY (`host_id`) REFERENCES `hosts`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
ALTER TABLE `hosts` ADD `front_door` text DEFAULT 'none' NOT NULL;--> statement-breakpoint
ALTER TABLE `hosts` ADD `front_door_host_id` text;--> statement-breakpoint
ALTER TABLE `hosts` ADD `tunnel_id` text;--> statement-breakpoint
ALTER TABLE `hosts` ADD `tunnel_token` text;--> statement-breakpoint
ALTER TABLE `hosts` ADD `tunnel_token_key_version` integer;--> statement-breakpoint
ALTER TABLE `hosts` ADD `tunnel_token_ack_at` text;--> statement-breakpoint
ALTER TABLE `hosts` ADD `tunnel_stale_connectors` text;--> statement-breakpoint
ALTER TABLE `hosts` ADD `public_listeners` text DEFAULT 'open' NOT NULL;--> statement-breakpoint
ALTER TABLE `hosts` ADD `front_door_domains` text;--> statement-breakpoint
ALTER TABLE `hosts` ADD `front_door_error` text;--> statement-breakpoint
CREATE UNIQUE INDEX `front_door_dns_records_host_id_hostname_idx` ON `front_door_dns_records` (`host_id`,`hostname`);