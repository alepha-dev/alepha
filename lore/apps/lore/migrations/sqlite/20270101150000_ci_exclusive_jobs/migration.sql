ALTER TABLE `code_ci_jobs` ADD `exclusive` integer;--> statement-breakpoint
ALTER TABLE `code_ci_jobs` ADD `waited_ms` integer;--> statement-breakpoint
ALTER TABLE `code_ci_jobs` ADD `waiting_since` text;--> statement-breakpoint
ALTER TABLE `code_ci_jobs` ADD `reason` text;