CREATE TABLE `chat_telegram_bots` (
	`id` text PRIMARY KEY,
	`created_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	`project_id` integer NOT NULL,
	`bot_token_sealed` text NOT NULL,
	`webhook_secret_sealed` text NOT NULL,
	`credential_key_version` integer DEFAULT 1 NOT NULL,
	`bot_username` text,
	`default_agent` text,
	`enabled` integer DEFAULT true NOT NULL,
	`webhook_url` text,
	`created_by` text,
	CONSTRAINT `fk_chat_telegram_bots_project_id_projects_id_fk` FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON DELETE CASCADE,
	CONSTRAINT `fk_chat_telegram_bots_created_by_users_id_fk` FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON DELETE SET NULL
);
--> statement-breakpoint
CREATE TABLE `chat_telegram_links` (
	`id` text PRIMARY KEY,
	`created_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	`project_id` integer NOT NULL,
	`user_id` text NOT NULL,
	`telegram_chat_id` text,
	`telegram_user_id` text,
	`telegram_username` text,
	`link_code` text,
	`link_code_expires_at` integer,
	`linked_at` integer,
	`active_agent` text,
	`forward_prompt_replies` integer DEFAULT true NOT NULL,
	`active_answer_id` text,
	CONSTRAINT `fk_chat_telegram_links_project_id_projects_id_fk` FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON DELETE CASCADE,
	CONSTRAINT `fk_chat_telegram_links_user_id_users_id_fk` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE UNIQUE INDEX `chat_telegram_bots_project_id_idx` ON `chat_telegram_bots` (`project_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `chat_telegram_links_project_id_user_id_idx` ON `chat_telegram_links` (`project_id`,`user_id`);--> statement-breakpoint
CREATE INDEX `chat_telegram_links_project_id_telegram_chat_id_idx` ON `chat_telegram_links` (`project_id`,`telegram_chat_id`);--> statement-breakpoint
CREATE INDEX `chat_telegram_links_project_id_link_code_idx` ON `chat_telegram_links` (`project_id`,`link_code`);--> statement-breakpoint
CREATE INDEX `chat_telegram_links_active_answer_id_idx` ON `chat_telegram_links` (`active_answer_id`);