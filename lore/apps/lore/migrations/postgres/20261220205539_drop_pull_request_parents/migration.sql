-- Quest Flow only (#Q5781, #E246): the second of three migrations dropping
-- the pull request tables, once their children went in the first.
-- alepha-allow-drop-table: the pull request lander was replaced by Quest Flow (#Q5779, #E246); its children went in the previous migration, so it is a leaf now.
DROP TABLE "landing_batches";--> statement-breakpoint
-- alepha-allow-drop-table: Lore Git pull requests were deleted (#Q5778, #E246); its children went in the previous migration, so it is a leaf now.
DROP TABLE "code_pull_requests";