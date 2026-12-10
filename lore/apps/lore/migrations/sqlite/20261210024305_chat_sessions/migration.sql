CREATE TABLE `chat_sessions` (
	`id` text PRIMARY KEY,
	`created_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	`project_id` integer NOT NULL,
	`room_id` text NOT NULL,
	`user_id` text NOT NULL,
	`agent_key` text NOT NULL,
	`session_id` text NOT NULL,
	`started` integer DEFAULT false NOT NULL,
	`host_id` text NOT NULL,
	`agent_cli` text NOT NULL,
	`workspace` text NOT NULL,
	`job_id` text,
	`active_answer_id` text,
	`last_message_id` text,
	`log_offset` integer DEFAULT 0 NOT NULL,
	`pending_command_id` text,
	`pending_message` text,
	`last_spoke_at` integer,
	CONSTRAINT `fk_chat_sessions_room_id_chat_rooms_id_fk` FOREIGN KEY (`room_id`) REFERENCES `chat_rooms`(`id`) ON DELETE CASCADE,
	CONSTRAINT `fk_chat_sessions_user_id_users_id_fk` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE UNIQUE INDEX `chat_sessions_room_id_user_id_agent_key_idx` ON `chat_sessions` (`room_id`,`user_id`,`agent_key`);--> statement-breakpoint
CREATE INDEX `chat_sessions_job_id_idx` ON `chat_sessions` (`job_id`);--> statement-breakpoint
CREATE INDEX `chat_sessions_session_id_idx` ON `chat_sessions` (`session_id`);--> statement-breakpoint
CREATE INDEX `chat_sessions_pending_command_id_idx` ON `chat_sessions` (`pending_command_id`);