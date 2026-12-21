CREATE TABLE `chat_credentials` (
	`id` text PRIMARY KEY,
	`created_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	`room_id` text NOT NULL,
	`sealed` text NOT NULL,
	CONSTRAINT `fk_chat_credentials_room_id_chat_rooms_id_fk` FOREIGN KEY (`room_id`) REFERENCES `chat_rooms`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE INDEX `chat_credentials_room_id_idx` ON `chat_credentials` (`room_id`);