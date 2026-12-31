-- Quest usage and model prices are gone (#Q6609): both tables, and the Plan
-- option `cost` that showed them.
DROP INDEX `model_prices_model_idx`;--> statement-breakpoint
DROP INDEX `quest_usage_quest_id_created_at_idx`;--> statement-breakpoint
DROP INDEX `quest_usage_project_id_created_at_idx`;--> statement-breakpoint
DROP INDEX `quest_usage_job_id_idx`;--> statement-breakpoint
-- alepha-allow-drop-table: the price table goes with quest usage (#Q6609), the owner agreed to lose its rows; nothing references it.
DROP TABLE `model_prices`;--> statement-breakpoint
-- alepha-allow-drop-table: what a quest cost is no longer recorded or shown (#Q6609), the owner agreed to lose its rows; a leaf, nothing references it.
DROP TABLE `quest_usage`;--> statement-breakpoint
UPDATE `project_capabilities` SET `options` = json_remove(`options`, '$.cost')
WHERE `key` = 'plan' AND json_type(`options`, '$.cost') IS NOT NULL;
