-- Ancestry answers for recorded commits no stored set holds (#Q5184): one new table, additive.
CREATE TABLE `commit_ancestries` (
	`id` text PRIMARY KEY,
	`created_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	`project_id` integer NOT NULL,
	`commit_sha` text NOT NULL,
	`head_sha` text NOT NULL,
	`ancestor` integer NOT NULL,
	CONSTRAINT `fk_commit_ancestries_project_id_projects_id_fk` FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE UNIQUE INDEX `commit_ancestries_project_id_head_sha_commit_sha_idx` ON `commit_ancestries` (`project_id`,`head_sha`,`commit_sha`);
