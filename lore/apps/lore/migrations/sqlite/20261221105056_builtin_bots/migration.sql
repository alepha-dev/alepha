ALTER TABLE `bots` ADD `builtin` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `host_jobs` ADD `bot` text;--> statement-breakpoint
ALTER TABLE `job_keys` ADD `bot` text;