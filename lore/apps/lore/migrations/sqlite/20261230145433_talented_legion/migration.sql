ALTER TABLE `machines` ADD `pending_upgrade_auto` integer;--> statement-breakpoint
ALTER TABLE `machines` ADD `upgrade_auto` integer;--> statement-breakpoint
ALTER TABLE `machines` ADD `upgrade_channel` text;--> statement-breakpoint
ALTER TABLE `machines` ADD `upgrade_behind_since` text;--> statement-breakpoint
ALTER TABLE `machines` ADD `upgrade_skipped` text;--> statement-breakpoint
ALTER TABLE `machines` ADD `upgrade_install_failures` text;