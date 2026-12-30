-- #Q6606: see the sqlite migration of the same name.
UPDATE "project_capabilities" SET "options" = "options" - 'hideQuestLog'
WHERE "key" = 'plan' AND "options" ? 'hideQuestLog';
