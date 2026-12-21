-- Bot names are handles (#Q5857): the built-ins are named after their role,
-- `job` becoming `runner`, `review` `reviewer` and `triage` `triager`,
-- with `worker` new, and a bot is mentioned by its name in any case, so a
-- project bot's name is its handle as written. Lander and Lore keep theirs.
--
-- A project bot holding one of the new reserved handles is deleted as
-- Settings > Bots deletes one (#Q5808): its handle cleared, the row kept.
UPDATE `bots` SET `handle` = NULL, `deleted_at` = CAST(unixepoch('subsec') * 1000 AS integer)
WHERE `builtin` = 0 AND `deleted_at` IS NULL AND `handle` IN ('runner', 'reviewer', 'triager', 'worker');--> statement-breakpoint
-- A project's override of a renamed built-in follows it.
UPDATE `bots` SET `handle` = 'runner', `name` = 'Runner' WHERE `builtin` = 1 AND `handle` = 'job';--> statement-breakpoint
UPDATE `bots` SET `handle` = 'reviewer', `name` = 'Reviewer' WHERE `builtin` = 1 AND `handle` = 'review';--> statement-breakpoint
UPDATE `bots` SET `handle` = 'triager', `name` = 'Triager' WHERE `builtin` = 1 AND `handle` = 'triage';--> statement-breakpoint
-- A project bot whose name is not its handle takes its handle as its name:
-- what members already mention it by.
UPDATE `bots` SET `name` = `handle`
WHERE `builtin` = 0 AND `handle` IS NOT NULL AND lower(`name`) <> `handle`;--> statement-breakpoint
-- Every stored handle of a renamed built-in: the job rooms it owns, the
-- answers it posted, the mentions of it, its jobs and their keys.
UPDATE `chat_rooms` SET `agent` = CASE `agent` WHEN 'job' THEN 'runner' WHEN 'review' THEN 'reviewer' ELSE 'triager' END WHERE `agent` IN ('job', 'review', 'triage');--> statement-breakpoint
UPDATE `chat_messages` SET `agent` = CASE `agent` WHEN 'job' THEN 'runner' WHEN 'review' THEN 'reviewer' ELSE 'triager' END WHERE `agent` IN ('job', 'review', 'triage');--> statement-breakpoint
UPDATE `chat_mentions` SET `agent` = CASE `agent` WHEN 'job' THEN 'runner' WHEN 'review' THEN 'reviewer' ELSE 'triager' END WHERE `agent` IN ('job', 'review', 'triage');--> statement-breakpoint
UPDATE `host_jobs` SET `bot` = CASE `bot` WHEN 'job' THEN 'runner' WHEN 'review' THEN 'reviewer' ELSE 'triager' END WHERE `bot` IN ('job', 'review', 'triage');--> statement-breakpoint
UPDATE `job_keys` SET `bot` = CASE `bot` WHEN 'job' THEN 'runner' WHEN 'review' THEN 'reviewer' ELSE 'triager' END WHERE `bot` IN ('job', 'review', 'triage');
