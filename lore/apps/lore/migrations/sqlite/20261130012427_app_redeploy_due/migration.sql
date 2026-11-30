ALTER TABLE `app_instances` ADD `redeploy_due_at` integer;--> statement-breakpoint
ALTER TABLE `app_instances` ADD `redeploy_reason` text;--> statement-breakpoint
ALTER TABLE `app_instances` ADD `redeploy_error` text;