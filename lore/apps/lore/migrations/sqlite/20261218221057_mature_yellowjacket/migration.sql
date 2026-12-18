ALTER TABLE `chat_rooms` ADD `host_job_id` text;--> statement-breakpoint
CREATE INDEX `chat_rooms_project_id_agent_idx` ON `chat_rooms` (`project_id`,`agent`);--> statement-breakpoint
CREATE INDEX `chat_rooms_host_job_id_idx` ON `chat_rooms` (`host_job_id`);