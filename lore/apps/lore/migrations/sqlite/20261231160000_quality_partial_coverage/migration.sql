PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_quality_runs` (
	`id` text PRIMARY KEY,
	`created_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	`project_id` integer NOT NULL,
	`day` text NOT NULL,
	`commit_sha` text NOT NULL,
	`branch` text NOT NULL,
	`coverage_lines` real NOT NULL,
	`coverage_statements` real,
	`coverage_functions` real NOT NULL,
	`coverage_branches` real,
	`tests_total` integer NOT NULL,
	`tests_passed` integer NOT NULL,
	`tests_failed` integer NOT NULL,
	`tests_skipped` integer NOT NULL,
	`duration_ms` integer NOT NULL,
	CONSTRAINT `fk_quality_runs_project_id_projects_id_fk` FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
INSERT INTO `__new_quality_runs`(`id`, `created_at`, `updated_at`, `project_id`, `day`, `commit_sha`, `branch`, `coverage_lines`, `coverage_statements`, `coverage_functions`, `coverage_branches`, `tests_total`, `tests_passed`, `tests_failed`, `tests_skipped`, `duration_ms`) SELECT `id`, `created_at`, `updated_at`, `project_id`, `day`, `commit_sha`, `branch`, `coverage_lines`, `coverage_statements`, `coverage_functions`, `coverage_branches`, `tests_total`, `tests_passed`, `tests_failed`, `tests_skipped`, `duration_ms` FROM `quality_runs`;--> statement-breakpoint
-- alepha-allow-drop-table: quality_runs is a leaf, rebuilt to make coverage_statements and coverage_branches nullable (#Q6715), every row copied
DROP TABLE `quality_runs`;--> statement-breakpoint
ALTER TABLE `__new_quality_runs` RENAME TO `quality_runs`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE UNIQUE INDEX `quality_runs_project_id_branch_day_idx` ON `quality_runs` (`project_id`,`branch`,`day`);--> statement-breakpoint
CREATE INDEX `quality_runs_project_id_day_idx` ON `quality_runs` (`project_id`,`day`);