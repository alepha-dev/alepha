DROP INDEX `chat_telegram_bots_project_id_idx`;--> statement-breakpoint
DROP INDEX `chat_telegram_links_project_id_user_id_idx`;--> statement-breakpoint
DROP INDEX `chat_telegram_links_project_id_telegram_chat_id_idx`;--> statement-breakpoint
DROP INDEX `chat_telegram_links_project_id_link_code_idx`;--> statement-breakpoint
DROP INDEX `chat_telegram_links_active_answer_id_idx`;--> statement-breakpoint
-- alepha-allow-drop-table: Telegram chat gateway removed; leaf table referenced by nothing
DROP TABLE `chat_telegram_bots`;--> statement-breakpoint
-- alepha-allow-drop-table: Telegram chat gateway removed; leaf table referenced by nothing
DROP TABLE `chat_telegram_links`;