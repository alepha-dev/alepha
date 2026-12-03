-- A job's idle guard (#Q4718): when its log last moved, whether a host's Bay
-- takes an idle window, and a prompt's window. Additive, no foreign key.
ALTER TABLE `host_jobs` ADD `last_event_at` text;--> statement-breakpoint
ALTER TABLE `hosts` ADD `jobs_idle_guard` integer;--> statement-breakpoint
ALTER TABLE `prompts` ADD `idle_seconds` integer;