-- Bot sprites (#Q5811): a bot is drawn as a pixel sprite, never an uploaded
-- picture. `avatar` (a file id) goes, `sprite` (a gallery name) comes, filled
-- for every existing row from its handle (its name once deleted) by the hash
-- `BotSprites.fromSeed` computes: the sum of each character's code point times
-- its 1-based position, modulo 15, indexing the gallery in its order. Change
-- one, change the other. The `chat-agent-avatars` files are deleted: no
-- bucket serves them any more, so their rows go and no purge job is left
-- failing on a bucket that no longer exists. Losing the pictures was accepted
-- before v1.
ALTER TABLE `bots` ADD `sprite` text;--> statement-breakpoint
UPDATE `bots` SET `sprite` = CASE (
    SELECT COALESCE(sum(unicode(substr(COALESCE(`bots`.`handle`, `bots`.`name`), `i`, 1)) * `i`), 0)
    FROM (WITH RECURSIVE `n`(`i`) AS (SELECT 1 UNION ALL SELECT `i` + 1 FROM `n` WHERE `i` < 64) SELECT `i` FROM `n`)
    WHERE `i` <= length(COALESCE(`bots`.`handle`, `bots`.`name`))
  ) % 15
    WHEN 0 THEN 'inky'
    WHEN 1 THEN 'hoot'
    WHEN 2 THEN 'whisk'
    WHEN 3 THEN 'pinch'
    WHEN 4 THEN 'spore'
    WHEN 5 THEN 'goo'
    WHEN 6 THEN 'hop'
    WHEN 7 THEN 'echo'
    WHEN 8 THEN 'prick'
    WHEN 9 THEN 'probe'
    WHEN 10 THEN 'quack'
    WHEN 11 THEN 'kit'
    WHEN 12 THEN 'drift'
    WHEN 13 THEN 'buzz'
    WHEN 14 THEN 'pip'
  END;--> statement-breakpoint
DELETE FROM `files` WHERE `bucket` = 'chat-agent-avatars';--> statement-breakpoint
ALTER TABLE `bots` DROP COLUMN `avatar`;
