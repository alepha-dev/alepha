ALTER TABLE `projects` ADD `review_policy` text;--> statement-breakpoint
ALTER TABLE `quests` ADD `review_at` integer;--> statement-breakpoint
ALTER TABLE `quests` ADD `reviewed_at` integer;--> statement-breakpoint
ALTER TABLE `quests` ADD `reviewed_by` text REFERENCES users(id) ON DELETE SET NULL;