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
--
-- The id is a random version 4 UUID, built from `randomblob`: SQLite has no
-- uuid function, and `event_subscriptions.id` is read as a UUID.
INSERT INTO `event_subscriptions` (`id`, `project_id`, `key`, `event`, `member_id`, `channels`, `not_mine`, `not_members`, `created_by`, `muted_at`)
SELECT
  lower(hex(randomblob(4))) || '-' || lower(hex(randomblob(2))) || '-4' || substr(lower(hex(randomblob(2))), 2) || '-' || substr('89ab', 1 + (abs(random()) % 4), 1) || substr(lower(hex(randomblob(2))), 2) || '-' || lower(hex(randomblob(6))),
  p.`id`,
  'mention|*|member:' || m.`user_id`,
  'mention',
  m.`user_id`,
  '["inapp"]',
  0,
  0,
  m.`user_id`,
  CASE WHEN EXISTS (
    SELECT 1 FROM `notification_preferences` np
    WHERE np.`user_id` = m.`user_id` AND np.`muted_categories` LIKE '%"mentions"%'
  ) THEN CAST(unixepoch('subsec') * 1000 AS integer) ELSE NULL END
FROM `organization_members` m
JOIN `projects` p ON p.`organization_id` = m.`organization_id`
WHERE p.`deleted_at` IS NULL AND NOT EXISTS (
  SELECT 1 FROM `event_subscriptions` s
  WHERE s.`project_id` = p.`id` AND s.`key` = 'mention|*|member:' || m.`user_id`
);
