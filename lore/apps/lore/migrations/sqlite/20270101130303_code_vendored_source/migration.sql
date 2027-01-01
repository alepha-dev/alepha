ALTER TABLE `code_dependencies` ADD `vendored` text;--> statement-breakpoint
ALTER TABLE `code_dependencies` ADD `vendored_behind` integer DEFAULT 0 NOT NULL;