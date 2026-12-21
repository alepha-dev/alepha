-- Reserved bot handles (#Q5808, #E240): `review`, `triage` and `lander` are
-- built-in bots now, and a project bot created before they were reserved
-- holds one of them, which MCP, the CLI and mentions resolve to the built-in.
-- Each such bot is deleted as Settings > Bots deletes one: its handle cleared
-- and `deleted_at` set, the row kept, so its past answers still show its name.
UPDATE `bots` SET `handle` = NULL, `deleted_at` = CAST(unixepoch('subsec') * 1000 AS integer)
WHERE `builtin` = 0 AND `deleted_at` IS NULL AND `handle` IN ('review', 'triage', 'lander');
