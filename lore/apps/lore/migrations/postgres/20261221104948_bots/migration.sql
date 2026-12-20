-- Bots (#Q5698): the table `chat_agents` becomes `bots`, renamed in place:
-- no `DROP TABLE`, no rebuild, every row and id kept (`chat_messages.agentId`,
-- `chat_mentions.agentId` and `job_keys.chatAgentId` point at them by value).
ALTER TABLE "chat_agents" RENAME TO "bots";--> statement-breakpoint
ALTER INDEX "chat_agents_project_id_handle_idx" RENAME TO "bots_project_id_handle_idx";--> statement-breakpoint
-- `chat:agent` becomes `bot:manage`, a Core group of its own, in ranks and
-- API keys: renamed where it is held (dropped where both are), and a row
-- holding `chat:*`, which covered it, gains `bot:*`. Safe to run twice.
UPDATE "organization_ranks" SET "permissions" = array_replace("permissions", 'chat:agent', 'bot:manage')
WHERE 'chat:agent' = ANY("permissions") AND NOT 'bot:manage' = ANY("permissions");--> statement-breakpoint
UPDATE "organization_ranks" SET "permissions" = array_remove("permissions", 'chat:agent')
WHERE 'chat:agent' = ANY("permissions");--> statement-breakpoint
UPDATE "organization_ranks" SET "permissions" = array_append("permissions", 'bot:*')
WHERE 'chat:*' = ANY("permissions") AND NOT 'bot:*' = ANY("permissions");--> statement-breakpoint
UPDATE "api_keys" SET "permissions" = array_replace("permissions", 'chat:agent', 'bot:manage')
WHERE 'chat:agent' = ANY("permissions") AND NOT 'bot:manage' = ANY("permissions");--> statement-breakpoint
UPDATE "api_keys" SET "permissions" = array_remove("permissions", 'chat:agent')
WHERE 'chat:agent' = ANY("permissions");--> statement-breakpoint
UPDATE "api_keys" SET "permissions" = array_append("permissions", 'bot:*')
WHERE 'chat:*' = ANY("permissions") AND NOT 'bot:*' = ANY("permissions");
