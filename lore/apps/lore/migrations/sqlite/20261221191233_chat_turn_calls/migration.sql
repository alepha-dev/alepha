CREATE TABLE `chat_turn_calls` (
	`id` text PRIMARY KEY,
	`created_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	`answer_id` text NOT NULL,
	`room_id` text NOT NULL,
	`tool` text NOT NULL,
	`arguments_hash` text NOT NULL,
	CONSTRAINT `fk_chat_turn_calls_answer_id_chat_messages_id_fk` FOREIGN KEY (`answer_id`) REFERENCES `chat_messages`(`id`) ON DELETE CASCADE,
	CONSTRAINT `fk_chat_turn_calls_room_id_chat_rooms_id_fk` FOREIGN KEY (`room_id`) REFERENCES `chat_rooms`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE UNIQUE INDEX `chat_turn_calls_answer_id_tool_arguments_hash_idx` ON `chat_turn_calls` (`answer_id`,`tool`,`arguments_hash`);