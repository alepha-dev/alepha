-- Quest usage and model prices are gone (#Q6609): both tables, and the Plan
-- option `cost` that showed them.
-- alepha-allow-drop-table: what a quest cost is no longer recorded or shown (#Q6609), the owner agreed to lose its rows; a leaf, nothing references it.
DROP TABLE "quest_usage";--> statement-breakpoint
-- alepha-allow-drop-table: the price table goes with quest usage (#Q6609), the owner agreed to lose its rows; nothing references it.
DROP TABLE "model_prices";--> statement-breakpoint
UPDATE "project_capabilities" SET "options" = "options" - 'cost'
WHERE "key" = 'plan' AND "options" ? 'cost';
