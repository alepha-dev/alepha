DROP INDEX `ai_conversations_user_id_updated_at_idx`;--> statement-breakpoint
DROP INDEX `ai_conversations_user_id_scope_updated_at_idx`;--> statement-breakpoint
DROP INDEX `ai_conversations_updated_at_idx`;--> statement-breakpoint
DROP INDEX `ai_messages_user_id_created_at_idx`;--> statement-breakpoint
DROP INDEX `ai_messages_conversation_id_seq_idx`;--> statement-breakpoint
DROP INDEX `ai_messages_created_at_idx`;--> statement-breakpoint
-- alepha-allow-drop-table: Alepha AI leaves Lore (#E202, #Q4899); FK-free leaf, referenced by nothing
DROP TABLE `ai_messages`;--> statement-breakpoint
-- alepha-allow-drop-table: Alepha AI leaves Lore (#E202, #Q4899); FK-free leaf, referenced by nothing
DROP TABLE `ai_conversations`;--> statement-breakpoint
ALTER TABLE `chat_messages` DROP COLUMN `ai_message_id`;--> statement-breakpoint
ALTER TABLE `chat_room_members` DROP COLUMN `ai_conversation_id`;--> statement-breakpoint
ALTER TABLE `chat_room_members` DROP COLUMN `ai_conversations`;