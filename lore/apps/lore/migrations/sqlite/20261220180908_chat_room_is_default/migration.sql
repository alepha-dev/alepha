ALTER TABLE `chat_rooms` ADD `is_default` integer DEFAULT false NOT NULL;--> statement-breakpoint
UPDATE `chat_rooms` SET `is_default` = 1, `archived_at` = NULL WHERE `name` = 'general' AND `private` = 0 AND `personal_of` IS NULL AND `direct_key` IS NULL AND `agent` IS NULL;
