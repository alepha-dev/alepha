-- A mention, and a direct message, reaches the phone by default (#Q6134):
-- `MentionEvents.subscribe` now writes the default `mention` row with
-- `inapp` and `push`; this moves the rows still at the old default.
--
-- A data migration, written by hand: no table changes shape here. Only a row
-- told `inapp` and nothing else is the old default: one its member gave
-- other ways is theirs, and is left alone. A paused row stays paused. A
-- member with no phone signed in is sent no push.
UPDATE "event_subscriptions"
SET "channels" = ARRAY['inapp', 'push']::text[]
WHERE "event" = 'mention'
  AND "member_id" IS NOT NULL
  AND "channels" = ARRAY['inapp']::text[];
