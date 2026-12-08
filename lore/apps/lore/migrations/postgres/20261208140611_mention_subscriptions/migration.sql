-- Every member gets the default `mention` subscription (#Q4802): a mention
-- tells a member only through their own subscription to the personal
-- `mention` event, in the app only, never by email. A member who joins from
-- now on gets the row from `MentionEvents.subscribe`; this writes it for
-- everybody who is a member already.
--
-- A data migration, written by hand: no table changes shape here. The row
-- is an ordinary one the member may delete or add email to; nothing writes
-- it again while they stay a member. `NOT EXISTS` on the key keeps a row a
-- member already set (and the unique index) intact. A deleted project
-- gets none.
--
-- A member who had muted the old `mentions` kind of message on their
-- account was told of no mention: their row is written paused (`muted_at`),
-- so they still are not, until they resume it.
INSERT INTO "event_subscriptions" ("id", "project_id", "key", "event", "member_id", "channels", "not_mine", "not_members", "created_by", "muted_at")
SELECT
  gen_random_uuid(),
  p."id",
  'mention|*|member:' || m."user_id",
  'mention',
  m."user_id",
  ARRAY['inapp']::text[],
  false,
  false,
  m."user_id",
  CASE WHEN EXISTS (
    SELECT 1 FROM "notification_preferences" np
    WHERE np."user_id" = m."user_id" AND 'mentions' = ANY(np."muted_categories")
  ) THEN now() ELSE NULL END
FROM "organization_members" m
JOIN "projects" p ON p."organization_id" = m."organization_id"
WHERE p."deleted_at" IS NULL AND NOT EXISTS (
  SELECT 1 FROM "event_subscriptions" s
  WHERE s."project_id" = p."id" AND s."key" = 'mention|*|member:' || m."user_id"
);
