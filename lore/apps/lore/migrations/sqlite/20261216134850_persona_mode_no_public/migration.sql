-- No public persona mode any more (#Q5259): a deployed copy signs personas
-- in through Lore's tickets only. A copy left in `public` keeps its key and
-- goes to `agents`; the deployments that recorded `public` read `agents`,
-- the mode their tickets kept working in. The mode row's readable copy
-- follows (its sealed value cannot be rewritten here: a deploy delivers a
-- sealed `public` as `agents`), and the login cards' snapshot goes. Such a
-- copy still runs `public` with its cards until it is deployed again: it is
-- owed a redeploy, which Lore runs within a minute (AppRedeployService).
UPDATE `app_instances` SET `redeploy_due_at` = CAST(unixepoch('subsec') * 1000 AS INTEGER), `redeploy_reason` = COALESCE(NULLIF(`redeploy_reason`, '') || ', ', '') || 'persona mode changed' WHERE `persona_mode` = 'public';--> statement-breakpoint
UPDATE `app_instances` SET `persona_mode` = 'agents' WHERE `persona_mode` = 'public';--> statement-breakpoint
UPDATE `deployments` SET `persona_mode` = 'agents' WHERE `persona_mode` = 'public';--> statement-breakpoint
UPDATE `app_secrets` SET `value` = 'agents' WHERE `key` = 'LORE_PERSONA_MODE' AND `value` = 'public';--> statement-breakpoint
DELETE FROM `app_secrets` WHERE `key` = 'LORE_PERSONAS';
