CREATE TABLE `chat_card_answers` (
	`id` text PRIMARY KEY,
	`created_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	`message_id` text NOT NULL,
	`room_id` text NOT NULL,
	`card_index` integer NOT NULL,
	`user_id` text,
	CONSTRAINT `fk_chat_card_answers_message_id_chat_messages_id_fk` FOREIGN KEY (`message_id`) REFERENCES `chat_messages`(`id`) ON DELETE CASCADE,
	CONSTRAINT `fk_chat_card_answers_room_id_chat_rooms_id_fk` FOREIGN KEY (`room_id`) REFERENCES `chat_rooms`(`id`) ON DELETE CASCADE,
	CONSTRAINT `fk_chat_card_answers_user_id_users_id_fk` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE SET NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `chat_card_answers_message_id_card_index_idx` ON `chat_card_answers` (`message_id`,`card_index`);