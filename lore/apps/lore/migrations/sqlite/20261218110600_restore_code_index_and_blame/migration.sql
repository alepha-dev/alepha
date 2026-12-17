CREATE TABLE `code_blame_cache` (
	`id` text PRIMARY KEY,
	`updated_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	`repository_id` integer NOT NULL,
	`commit_sha` text NOT NULL,
	`path` text NOT NULL,
	`status` text NOT NULL,
	`ranges` text NOT NULL,
	`stopped_at_sha` text,
	`steps` integer NOT NULL,
	`state` text,
	CONSTRAINT `fk_code_blame_cache_repository_id_code_repositories_id_fk` FOREIGN KEY (`repository_id`) REFERENCES `code_repositories`(`id`) ON DELETE RESTRICT
);
--> statement-breakpoint
CREATE TABLE `code_commit_parents` (
	`id` text PRIMARY KEY,
	`repository_id` integer NOT NULL,
	`sha` text NOT NULL,
	`parent_sha` text NOT NULL,
	`position` integer NOT NULL,
	CONSTRAINT `fk_code_commit_parents_repository_id_code_repositories_id_fk` FOREIGN KEY (`repository_id`) REFERENCES `code_repositories`(`id`) ON DELETE RESTRICT
);
--> statement-breakpoint
CREATE TABLE `code_commit_paths` (
	`id` text PRIMARY KEY,
	`repository_id` integer NOT NULL,
	`commit_sha` text NOT NULL,
	`path` text NOT NULL,
	`old_path` text,
	`kind` text NOT NULL,
	`old_blob_sha` text,
	`new_blob_sha` text,
	CONSTRAINT `fk_code_commit_paths_repository_id_code_repositories_id_fk` FOREIGN KEY (`repository_id`) REFERENCES `code_repositories`(`id`) ON DELETE RESTRICT
);
--> statement-breakpoint
CREATE TABLE `code_commits` (
	`id` text PRIMARY KEY,
	`repository_id` integer NOT NULL,
	`sha` text NOT NULL,
	`first_parent` text,
	`parents` text NOT NULL,
	`tree_sha` text NOT NULL,
	`author_name` text NOT NULL,
	`author_email` text NOT NULL,
	`authored_at` integer NOT NULL,
	`committer_name` text NOT NULL,
	`committer_email` text NOT NULL,
	`committed_at` integer NOT NULL,
	`subject` text NOT NULL,
	`body` text NOT NULL,
	CONSTRAINT `fk_code_commits_repository_id_code_repositories_id_fk` FOREIGN KEY (`repository_id`) REFERENCES `code_repositories`(`id`) ON DELETE RESTRICT
);
--> statement-breakpoint
CREATE UNIQUE INDEX `code_blame_cache_repository_id_commit_sha_path_idx` ON `code_blame_cache` (`repository_id`,`commit_sha`,`path`);--> statement-breakpoint
CREATE UNIQUE INDEX `code_commit_parents_repository_id_sha_parent_sha_idx` ON `code_commit_parents` (`repository_id`,`sha`,`parent_sha`);--> statement-breakpoint
CREATE INDEX `code_commit_parents_repository_id_parent_sha_idx` ON `code_commit_parents` (`repository_id`,`parent_sha`);--> statement-breakpoint
CREATE UNIQUE INDEX `code_commit_paths_repository_id_commit_sha_path_idx` ON `code_commit_paths` (`repository_id`,`commit_sha`,`path`);--> statement-breakpoint
CREATE INDEX `code_commit_paths_repository_id_path_idx` ON `code_commit_paths` (`repository_id`,`path`);--> statement-breakpoint
CREATE UNIQUE INDEX `code_commits_repository_id_sha_idx` ON `code_commits` (`repository_id`,`sha`);--> statement-breakpoint
CREATE INDEX `code_commits_repository_id_committed_at_idx` ON `code_commits` (`repository_id`,`committed_at`);