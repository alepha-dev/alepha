-- The Go Bay's hosts are retired (#E207, #Q4968). Every reference to one is
-- cleared, then the hosts themselves: their legacy agent jobs and job logs go
-- by cascade (accepted: that history is lost). `hosts` and `host_commands`
-- stay, empty (`RetiredHostTable`). Agent accounts are untouched: see
-- `AgentAccountBackfill`.
UPDATE `monitors` SET `grace_host` = NULL WHERE `grace_host` IN (SELECT `slug` FROM `hosts`);
--> statement-breakpoint
UPDATE `prompts` SET `host` = NULL WHERE `host` IN (SELECT `slug` FROM `hosts`);
--> statement-breakpoint
UPDATE `chat_agents` SET `host_id` = NULL WHERE `host_id` IN (SELECT `id` FROM `hosts`);
--> statement-breakpoint
UPDATE `deployments` SET `command_id` = NULL WHERE `command_id` IN (SELECT `id` FROM `host_commands`);
--> statement-breakpoint
-- A Cloudflare host's id stays in `resource_host_id`: repointing the copy to
-- an account carries it into `resource_account_id`, so its next deploy finds
-- its Worker, D1 and R2 by name instead of creating empty ones.
UPDATE `app_instances` SET `resource_host_id` = NULL WHERE `resource_host_id` IN (SELECT `id` FROM `hosts` WHERE `type` <> 'cloudflare');
--> statement-breakpoint
UPDATE `app_instances` SET `host_id` = NULL WHERE `host_id` IS NOT NULL;
--> statement-breakpoint
UPDATE `stacks` SET `host_id` = NULL WHERE `host_id` IS NOT NULL;
--> statement-breakpoint
UPDATE `stack_environments` SET `host_id` = NULL WHERE `host_id` IS NOT NULL;
--> statement-breakpoint
DELETE FROM `host_commands`;
--> statement-breakpoint
DELETE FROM `hosts`;
--> statement-breakpoint
DROP INDEX `analytics_host_stats_raw_time_bucket_host_id_idx`;--> statement-breakpoint
DROP INDEX `analytics_host_stats_rolled_time_bucket_host_id_idx`;--> statement-breakpoint
DROP INDEX `front_door_dns_records_host_id_hostname_idx`;--> statement-breakpoint
DROP INDEX `host_events_host_id_event_id_idx`;--> statement-breakpoint
DROP INDEX `host_events_host_id_app_env_at_idx`;--> statement-breakpoint
DROP INDEX `host_inventories_host_id_idx`;--> statement-breakpoint
DROP INDEX `host_job_logs_job_id_stream_offset_idx`;--> statement-breakpoint
DROP INDEX `host_projects_host_id_project_id_idx`;--> statement-breakpoint
DROP INDEX `host_projects_project_id_idx`;--> statement-breakpoint
-- alepha-allow-drop-table: #Q4968, the Go Bay's hosts are retired; a leaf with no child, emptied above
DROP TABLE `analytics_host_stats_raw`;--> statement-breakpoint
-- alepha-allow-drop-table: #Q4968, the Go Bay's hosts are retired; a leaf with no child, emptied above
DROP TABLE `analytics_host_stats_rolled`;--> statement-breakpoint
-- alepha-allow-drop-table: #Q4968, the Go Bay's hosts are retired; a leaf with no child, emptied above
DROP TABLE `front_door_dns_records`;--> statement-breakpoint
-- alepha-allow-drop-table: #Q4968, the Go Bay's hosts are retired; a leaf with no child, emptied above
DROP TABLE `host_events`;--> statement-breakpoint
-- alepha-allow-drop-table: #Q4968, the Go Bay's hosts are retired; a leaf with no child, emptied above
DROP TABLE `host_inventories`;--> statement-breakpoint
-- alepha-allow-drop-table: #Q4968, the Go Bay's hosts are retired; a leaf with no child, emptied above
DROP TABLE `host_job_logs`;--> statement-breakpoint
-- alepha-allow-drop-table: #Q4968, the Go Bay's hosts are retired; a leaf with no child, emptied above
DROP TABLE `host_projects`;--> statement-breakpoint
ALTER TABLE `projects` DROP COLUMN `default_host_id`;--> statement-breakpoint
ALTER TABLE `projects` DROP COLUMN `default_deploy_host_id`;