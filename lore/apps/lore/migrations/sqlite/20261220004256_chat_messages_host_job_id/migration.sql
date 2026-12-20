ALTER TABLE `chat_messages` ADD `host_job_id` text;--> statement-breakpoint
UPDATE `chat_messages` SET `host_job_id` = json_extract(`agent_run`, '$.jobId') WHERE `agent` = 'job' AND `host_job_id` IS NULL AND json_extract(`agent_run`, '$.jobId') IS NOT NULL;--> statement-breakpoint
CREATE INDEX `chat_messages_host_job_id_idx` ON `chat_messages` (`host_job_id`);