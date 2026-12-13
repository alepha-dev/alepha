CREATE TABLE `landing_batch_sources` (
	`id` text PRIMARY KEY,
	`batch_id` text NOT NULL,
	`project_id` integer NOT NULL,
	`pull_request_id` text NOT NULL,
	`head_sha` text NOT NULL,
	`outcome` text DEFAULT 'taken' NOT NULL,
	`reason` text,
	`skipped_at` text,
	`note` text,
	`quest_ids` text DEFAULT '[]' NOT NULL,
	`epic_ids` text DEFAULT '[]' NOT NULL,
	`created_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	CONSTRAINT `fk_landing_batch_sources_batch_id_landing_batches_id_fk` FOREIGN KEY (`batch_id`) REFERENCES `landing_batches`(`id`) ON DELETE CASCADE,
	CONSTRAINT `fk_landing_batch_sources_pull_request_id_pull_requests_id_fk` FOREIGN KEY (`pull_request_id`) REFERENCES `pull_requests`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE TABLE `landing_batches` (
	`id` text PRIMARY KEY,
	`project_id` integer NOT NULL,
	`status` text DEFAULT 'open' NOT NULL,
	`open_project_id` integer,
	`job_id` text,
	`runs` integer DEFAULT 0 NOT NULL,
	`landing_pull_request_id` text,
	`reason` text,
	`created_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	`ended_at` text,
	CONSTRAINT `fk_landing_batches_project_id_projects_id_fk` FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON DELETE CASCADE,
	CONSTRAINT `fk_landing_batches_landing_pull_request_id_pull_requests_id_fk` FOREIGN KEY (`landing_pull_request_id`) REFERENCES `pull_requests`(`id`) ON DELETE SET NULL
);
--> statement-breakpoint
CREATE INDEX `landing_batch_sources_batch_id_idx` ON `landing_batch_sources` (`batch_id`);--> statement-breakpoint
CREATE INDEX `landing_batch_sources_pull_request_id_head_sha_idx` ON `landing_batch_sources` (`pull_request_id`,`head_sha`);--> statement-breakpoint
CREATE UNIQUE INDEX `landing_batches_open_project_id_idx` ON `landing_batches` (`open_project_id`);--> statement-breakpoint
CREATE INDEX `landing_batches_project_id_created_at_idx` ON `landing_batches` (`project_id`,`created_at`);