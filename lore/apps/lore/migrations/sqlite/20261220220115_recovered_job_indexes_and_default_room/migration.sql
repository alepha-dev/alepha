ALTER TABLE `chat_messages` ADD `host_job_id` text;--> statement-breakpoint
ALTER TABLE `chat_rooms` ADD `is_default` integer DEFAULT false NOT NULL;--> statement-breakpoint
UPDATE `chat_messages` SET `host_job_id` = json_extract(`agent_run`, '$.jobId') WHERE `agent` = 'job' AND `host_job_id` IS NULL AND json_extract(`agent_run`, '$.jobId') IS NOT NULL;--> statement-breakpoint
UPDATE `chat_rooms` SET `is_default` = 1, `archived_at` = NULL WHERE `name` = 'general' AND `private` = 0 AND `personal_of` IS NULL AND `direct_key` IS NULL AND `agent` IS NULL;--> statement-breakpoint
CREATE INDEX `chat_messages_host_job_id_idx` ON `chat_messages` (`host_job_id`);--> statement-breakpoint
CREATE INDEX `job_cron_claims_instant_idx` ON `job_cron_claims` (`instant`);