CREATE TABLE `chat_pending_calls` (
	`id` text PRIMARY KEY,
	`project_id` integer NOT NULL,
	`room_id` text NOT NULL,
	`message_id` text NOT NULL,
	`session_id` text NOT NULL,
	`job_id` text NOT NULL,
	`user_id` text NOT NULL,
	`tool` text NOT NULL,
	`arguments` text NOT NULL,
	`arguments_hash` text NOT NULL,
	`status` text NOT NULL,
	`created_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	`decided_at` integer,
	`expires_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `chat_pending_calls_session_id_user_id_tool_arguments_hash_idx` ON `chat_pending_calls` (`session_id`,`user_id`,`tool`,`arguments_hash`);--> statement-breakpoint
CREATE INDEX `chat_pending_calls_message_id_idx` ON `chat_pending_calls` (`message_id`);--> statement-breakpoint
CREATE INDEX `chat_pending_calls_project_id_idx` ON `chat_pending_calls` (`project_id`);