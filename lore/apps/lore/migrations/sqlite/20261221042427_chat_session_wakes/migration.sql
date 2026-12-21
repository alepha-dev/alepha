CREATE TABLE `chat_session_wakes` (
	`id` text PRIMARY KEY,
	`project_id` integer NOT NULL,
	`room_id` text NOT NULL,
	`pending_room_id` text,
	`user_id` text NOT NULL,
	`kind` text NOT NULL,
	`note` text NOT NULL,
	`wake_at` integer,
	`event` text,
	`subject_kind` text,
	`subject_id` text,
	`chain` integer NOT NULL,
	`chain_started_at` integer NOT NULL,
	`created_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	`fired_at` integer,
	`cancelled_at` integer,
	`cancel_reason` text
);
--> statement-breakpoint
ALTER TABLE `chat_messages` ADD `wake` text;--> statement-breakpoint
CREATE UNIQUE INDEX `chat_session_wakes_pending_room_id_idx` ON `chat_session_wakes` (`pending_room_id`);--> statement-breakpoint
CREATE INDEX `chat_session_wakes_room_id_created_at_idx` ON `chat_session_wakes` (`room_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `chat_session_wakes_project_id_idx` ON `chat_session_wakes` (`project_id`);