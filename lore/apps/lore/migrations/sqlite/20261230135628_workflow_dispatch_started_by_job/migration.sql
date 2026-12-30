ALTER TABLE `workflow_dispatches` ADD `started_by_job_id` text;--> statement-breakpoint
CREATE INDEX `workflow_dispatches_started_by_job_id_idx` ON `workflow_dispatches` (`started_by_job_id`);