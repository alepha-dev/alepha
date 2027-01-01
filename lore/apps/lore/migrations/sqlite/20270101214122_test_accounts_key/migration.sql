-- Custom SQL migration file, put your code below! --
-- Persona sign-in runs on the framework's test accounts (#Q6876), which read
-- TEST_ACCOUNTS_KEY: the same key under its new name. Dated now, so a copy
-- whose live deploy still carries the old name reads as not deployed since.
-- The mode no longer travels: the copy's persona_mode column holds it.
UPDATE `app_secrets` SET `key` = 'TEST_ACCOUNTS_KEY', `updated_at` = unixepoch('subsec') * 1000 WHERE `key` = 'LORE_PERSONA_KEY';--> statement-breakpoint
DELETE FROM `app_secrets` WHERE `key` = 'LORE_PERSONA_MODE';
