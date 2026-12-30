-- #Q6606: Plan's "Hide My quests" became "My quests", which shows the pane and
-- is off by default. The old switch's stored values mean nothing any more and
-- are dropped; nothing else in `options` changes. Safe to run twice.
UPDATE `project_capabilities` SET `options` = json_remove(`options`, '$.hideQuestLog')
WHERE `key` = 'plan' AND json_type(`options`, '$.hideQuestLog') IS NOT NULL;
