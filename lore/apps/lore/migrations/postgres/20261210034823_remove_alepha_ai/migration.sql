-- alepha-allow-drop-table: Alepha AI leaves Lore (#E202, #Q4899); FK-free leaf, referenced by nothing
DROP TABLE "ai_messages";--> statement-breakpoint
-- alepha-allow-drop-table: Alepha AI leaves Lore (#E202, #Q4899); FK-free leaf, referenced by nothing
DROP TABLE "ai_conversations";--> statement-breakpoint
ALTER TABLE "chat_messages" DROP COLUMN "ai_message_id";--> statement-breakpoint
ALTER TABLE "chat_room_members" DROP COLUMN "ai_conversation_id";--> statement-breakpoint
ALTER TABLE "chat_room_members" DROP COLUMN "ai_conversations";--> statement-breakpoint
DROP TYPE "ai_messages_role_enum";