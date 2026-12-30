CREATE TABLE `code_dependencies` (
	`id` text PRIMARY KEY,
	`repository_id` integer NOT NULL,
	`commit_sha` text,
	`state` text NOT NULL,
	`manager` text,
	`lockfile` text,
	`major` integer DEFAULT 0 NOT NULL,
	`minor` integer DEFAULT 0 NOT NULL,
	`patch` integer DEFAULT 0 NOT NULL,
	`total` integer DEFAULT 0 NOT NULL,
	`packages` text NOT NULL,
	`checked_at` integer,
	`refresh_requested_at` integer,
	`refresh_served_at` integer,
	CONSTRAINT `fk_code_dependencies_repository_id_code_repositories_id_fk` FOREIGN KEY (`repository_id`) REFERENCES `code_repositories`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE UNIQUE INDEX `code_dependencies_repository_id_idx` ON `code_dependencies` (`repository_id`);