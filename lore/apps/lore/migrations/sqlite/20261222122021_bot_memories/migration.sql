CREATE TABLE `bot_memories` (
	`id` text PRIMARY KEY,
	`created_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	`project_id` integer NOT NULL,
	`handle` text NOT NULL,
	`folio_id` text NOT NULL,
	CONSTRAINT `fk_bot_memories_project_id_projects_id_fk` FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE UNIQUE INDEX `bot_memories_project_id_handle_idx` ON `bot_memories` (`project_id`,`handle`);