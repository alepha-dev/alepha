ALTER TABLE `epic_review_items` ADD `answered_by_bot` text;--> statement-breakpoint
ALTER TABLE `epic_review_items` ADD `created_by_bot` text;--> statement-breakpoint
ALTER TABLE `epic_reviews` ADD `created_by_bot` text;--> statement-breakpoint
ALTER TABLE `folio_revisions` ADD `bot` text;--> statement-breakpoint
ALTER TABLE `folio_rows` ADD `updated_by_bot` text;