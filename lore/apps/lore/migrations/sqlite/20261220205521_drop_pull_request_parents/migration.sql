-- Quest Flow only (#Q5781, #E246): the second of three migrations dropping
-- the pull request tables, once their children went in the first.
DROP INDEX `code_pull_requests_repository_id_number_idx`;--> statement-breakpoint
DROP INDEX `code_pull_requests_repository_id_state_idx`;--> statement-breakpoint
DROP INDEX `code_pull_requests_repository_id_head_ref_idx`;--> statement-breakpoint
DROP INDEX `code_pull_requests_project_id_state_idx`;--> statement-breakpoint
DROP INDEX `landing_batches_open_project_id_idx`;--> statement-breakpoint
DROP INDEX `landing_batches_project_id_created_at_idx`;--> statement-breakpoint
-- alepha-allow-drop-table: Lore Git pull requests were deleted (#Q5778, #E246); its children went in the previous migration, so it is a leaf now.
DROP TABLE `code_pull_requests`;--> statement-breakpoint
-- alepha-allow-drop-table: the pull request lander was replaced by Quest Flow (#Q5779, #E246); its children went in the previous migration, so it is a leaf now.
DROP TABLE `landing_batches`;