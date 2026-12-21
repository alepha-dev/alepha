-- Bot sprites (#Q5811): a bot is drawn as a pixel sprite, never an uploaded
-- picture. `avatar` (a file id) goes, `sprite` (a gallery name) comes, filled
-- for every existing row from its handle (its name once deleted) by the hash
-- `BotSprites.fromSeed` computes: the sum of each character's code point times
-- its 1-based position, modulo 15, indexing the gallery in its order. Change
-- one, change the other. The `chat-agent-avatars` files are deleted: no
-- bucket serves them any more, so their rows go and no purge job is left
-- failing on a bucket that no longer exists. Losing the pictures was accepted
-- before v1.
ALTER TABLE "bots" ADD COLUMN "sprite" text;--> statement-breakpoint
UPDATE "bots" SET "sprite" = (ARRAY['inky', 'hoot', 'whisk', 'pinch', 'spore', 'goo', 'hop', 'echo', 'prick', 'probe', 'quack', 'kit', 'drift', 'buzz', 'pip'])[1 + ((
  SELECT COALESCE(sum(ascii(substr(COALESCE("bots"."handle", "bots"."name"), "i", 1)) * "i"), 0)
  FROM generate_series(1, length(COALESCE("bots"."handle", "bots"."name"))) AS "i"
) % 15)::integer];--> statement-breakpoint
DELETE FROM "files" WHERE "bucket" = 'chat-agent-avatars';--> statement-breakpoint
ALTER TABLE "bots" DROP COLUMN "avatar";
