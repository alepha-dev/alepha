-- Quest Flow only (#Q5781, #E246): the last of three migrations dropping the
-- pull request tables, once their children went in the first two.
DROP INDEX `pull_requests_code_provider_base_url_repository_id_number_idx`;--> statement-breakpoint
DROP INDEX `pull_requests_project_id_state_idx`;--> statement-breakpoint
DROP INDEX `pull_requests_project_id_head_ref_idx`;--> statement-breakpoint
-- alepha-allow-drop-table: Lore no longer tracks forge pull requests (#Q5778, #E246); its children went in the previous migrations, so it is a leaf now, and quests keep their own pull request history as JSON.
DROP TABLE `pull_requests`;