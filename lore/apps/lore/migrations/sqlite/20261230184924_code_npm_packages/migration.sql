CREATE TABLE `code_npm_packages` (
	`id` text PRIMARY KEY,
	`name` text NOT NULL,
	`status` text NOT NULL,
	`latest` text,
	`repository` text,
	`releases` text NOT NULL,
	`etag` text,
	`checked_at` integer NOT NULL,
	`used_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `code_npm_packages_name_idx` ON `code_npm_packages` (`name`);--> statement-breakpoint
CREATE INDEX `code_npm_packages_used_at_idx` ON `code_npm_packages` (`used_at`);