-- Quest Flow only (#Q5781, #E246): a project's landing setting is `lore` or
-- `review` now; `github` (GitHub's auto-merge of a job pull request) lands
-- like `lore`, the default, stored as no value. A folio link to a pull
-- request has no kind to read it as any more, and no `pull_request.*` event
-- is raised: the subscriptions to one go, and the prompt triggers forget it.
-- The pull request tables go in three migrations, children first, since no
-- migration may drop a table that still has CASCADE or SET NULL children.
UPDATE "projects" SET "job_merge_policy" = NULL WHERE "job_merge_policy" = 'github';--> statement-breakpoint
DELETE FROM "folio_links" WHERE "target_type" = 'pull_request';--> statement-breakpoint
DELETE FROM "event_subscriptions" WHERE left("event", 13) = 'pull_request.';--> statement-breakpoint
UPDATE "prompts" SET "event_keys" = ARRAY(SELECT "key" FROM unnest("event_keys") AS "key" WHERE left("key", 13) <> 'pull_request.') WHERE EXISTS (SELECT 1 FROM unnest("event_keys") AS "key" WHERE left("key", 13) = 'pull_request.');--> statement-breakpoint
-- alepha-allow-drop-table: the pull request lander was replaced by Quest Flow (#Q5779, #E246); a leaf, read by nothing.
DROP TABLE "landing_batch_sources";--> statement-breakpoint
-- alepha-allow-drop-table: Lore Git pull requests were deleted (#Q5778, #E246); a leaf, read by nothing.
DROP TABLE "code_pull_request_comments";--> statement-breakpoint
-- alepha-allow-drop-table: Lore Git pull requests were deleted (#Q5778, #E246); a leaf, read by nothing.
DROP TABLE "code_pull_request_reviews";--> statement-breakpoint
ALTER TABLE "projects" DROP COLUMN "landing_mode";