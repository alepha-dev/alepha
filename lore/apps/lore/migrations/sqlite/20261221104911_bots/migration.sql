-- Bots (#Q5698): the table `chat_agents` becomes `bots`, renamed in place:
-- no `DROP TABLE`, no rebuild, every row and id kept (`chat_messages.agentId`,
-- `chat_mentions.agentId` and `job_keys.chatAgentId` point at them by value).
ALTER TABLE `chat_agents` RENAME TO `bots`;--> statement-breakpoint
DROP INDEX `chat_agents_project_id_handle_idx`;--> statement-breakpoint
CREATE UNIQUE INDEX `bots_project_id_handle_idx` ON `bots` (`project_id`,`handle`);--> statement-breakpoint
-- `chat:agent` becomes `bot:manage`, a Core group of its own, in ranks and
-- API keys: renamed where it is held (dropped where both are), and a row
-- holding `chat:*`, which covered it, gains `bot:*`. Safe to run twice.
UPDATE `organization_ranks` SET `permissions` = (SELECT json_group_array(CASE value WHEN 'chat:agent' THEN 'bot:manage' ELSE value END) FROM json_each(`permissions`))
WHERE EXISTS (SELECT 1 FROM json_each(`permissions`) WHERE value = 'chat:agent')
  AND NOT EXISTS (SELECT 1 FROM json_each(`permissions`) WHERE value = 'bot:manage');--> statement-breakpoint
UPDATE `organization_ranks` SET `permissions` = (SELECT json_group_array(value) FROM json_each(`permissions`) WHERE value <> 'chat:agent')
WHERE EXISTS (SELECT 1 FROM json_each(`permissions`) WHERE value = 'chat:agent');--> statement-breakpoint
UPDATE `organization_ranks` SET `permissions` = json_insert(`permissions`, '$[#]', 'bot:*')
WHERE EXISTS (SELECT 1 FROM json_each(`permissions`) WHERE value = 'chat:*')
  AND NOT EXISTS (SELECT 1 FROM json_each(`permissions`) WHERE value = 'bot:*');--> statement-breakpoint
UPDATE `api_keys` SET `permissions` = (SELECT json_group_array(CASE value WHEN 'chat:agent' THEN 'bot:manage' ELSE value END) FROM json_each(`permissions`))
WHERE EXISTS (SELECT 1 FROM json_each(`permissions`) WHERE value = 'chat:agent')
  AND NOT EXISTS (SELECT 1 FROM json_each(`permissions`) WHERE value = 'bot:manage');--> statement-breakpoint
UPDATE `api_keys` SET `permissions` = (SELECT json_group_array(value) FROM json_each(`permissions`) WHERE value <> 'chat:agent')
WHERE EXISTS (SELECT 1 FROM json_each(`permissions`) WHERE value = 'chat:agent');--> statement-breakpoint
UPDATE `api_keys` SET `permissions` = json_insert(`permissions`, '$[#]', 'bot:*')
WHERE EXISTS (SELECT 1 FROM json_each(`permissions`) WHERE value = 'chat:*')
  AND NOT EXISTS (SELECT 1 FROM json_each(`permissions`) WHERE value = 'bot:*');
