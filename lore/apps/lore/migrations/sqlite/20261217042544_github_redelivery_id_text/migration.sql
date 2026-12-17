PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_github_redeliveries` (
	`id` text PRIMARY KEY,
	`hook_delivery_id` text NOT NULL,
	`asked_at` text NOT NULL
);
--> statement-breakpoint
INSERT INTO `__new_github_redeliveries`(`id`, `hook_delivery_id`, `asked_at`) SELECT `id`, `hook_delivery_id`, `asked_at` FROM `github_redeliveries`;--> statement-breakpoint
-- alepha-allow-drop-table: github_redeliveries is a leaf, rebuilt to make hook_delivery_id text (#Q5335), every row copied
DROP TABLE `github_redeliveries`;--> statement-breakpoint
ALTER TABLE `__new_github_redeliveries` RENAME TO `github_redeliveries`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE INDEX `github_redeliveries_asked_at_idx` ON `github_redeliveries` (`asked_at`);