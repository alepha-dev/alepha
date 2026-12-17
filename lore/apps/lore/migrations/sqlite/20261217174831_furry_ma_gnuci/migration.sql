ALTER TABLE `chat_sessions` ADD `model` text;--> statement-breakpoint
ALTER TABLE `chat_sessions` ADD `model_override` text;--> statement-breakpoint
ALTER TABLE `chat_sessions` ADD `source_override` text;--> statement-breakpoint
ALTER TABLE `chat_sessions` ADD `context_tokens` integer;--> statement-breakpoint
ALTER TABLE `chat_sessions` ADD `context_window` integer;--> statement-breakpoint
ALTER TABLE `chat_sessions` ADD `turns` integer;--> statement-breakpoint
ALTER TABLE `chat_sessions` ADD `last_turn_ms` integer;--> statement-breakpoint
ALTER TABLE `chat_sessions` ADD `commit` text;--> statement-breakpoint
ALTER TABLE `chat_sessions` ADD `ref` text;