-- #Q4986: a read state that names no message of its room was a pending message's local v4 id (#Q4965),
-- which sorts past every later v7 id: the room never read as unread again. It goes to the room's newest
-- message, so the member sees what they saw and the next message reads as unread. A message is never
-- deleted alone (only soft-deleted, or with its room), so no valid read state matches.
UPDATE "chat_room_members" SET "last_read_message_id" = (SELECT "id" FROM "chat_messages" WHERE "chat_messages"."room_id" = "chat_room_members"."room_id" ORDER BY "id" DESC LIMIT 1) WHERE "last_read_message_id" IS NOT NULL AND NOT EXISTS (SELECT 1 FROM "chat_messages" WHERE "chat_messages"."room_id" = "chat_room_members"."room_id" AND "chat_messages"."id" = "chat_room_members"."last_read_message_id");
