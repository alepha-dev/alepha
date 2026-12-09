DROP INDEX `chat_agent_budgets_project_id_idx`;--> statement-breakpoint
DROP INDEX `chat_agent_charges_project_id_created_at_idx`;--> statement-breakpoint
DROP INDEX `chat_agent_charges_user_id_created_at_idx`;--> statement-breakpoint
-- alepha-allow-drop-table: the project AI budget for agents is removed (#Q4828); a leaf, referenced by nothing
DROP TABLE `chat_agent_budgets`;--> statement-breakpoint
-- alepha-allow-drop-table: the project AI budget for agents is removed (#Q4828); a leaf, referenced by nothing
DROP TABLE `chat_agent_charges`;