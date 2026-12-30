CREATE TABLE `chat_session_orders` (
	`id` text PRIMARY KEY,
	`project_id` integer NOT NULL,
	`user_id` text NOT NULL,
	`pins` text NOT NULL,
	`created_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	CONSTRAINT `fk_chat_session_orders_project_id_projects_id_fk` FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON DELETE CASCADE,
	CONSTRAINT `fk_chat_session_orders_user_id_users_id_fk` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE UNIQUE INDEX `chat_session_orders_project_id_user_id_idx` ON `chat_session_orders` (`project_id`,`user_id`);--> statement-breakpoint
CREATE INDEX `chat_session_orders_user_id_idx` ON `chat_session_orders` (`user_id`);