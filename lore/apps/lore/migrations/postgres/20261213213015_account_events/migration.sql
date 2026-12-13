-- #Q5082: the agent_account.* events are folded into account.*, which every provider raises.
-- A subscription keeps its row: its event, and its key, which starts with the event, are renamed.
-- The recent events are renamed too, so a reader and a pending delivery find their definition.
UPDATE "event_subscriptions" SET "event" = 'account.created', "key" = 'account.created' || substr("key", 22) WHERE "event" = 'agent_account.created';--> statement-breakpoint
UPDATE "project_events" SET "name" = 'account.created' WHERE "name" = 'agent_account.created';--> statement-breakpoint
UPDATE "event_subscriptions" SET "event" = 'account.revoked', "key" = 'account.revoked' || substr("key", 22) WHERE "event" = 'agent_account.revoked';--> statement-breakpoint
UPDATE "project_events" SET "name" = 'account.revoked' WHERE "name" = 'agent_account.revoked';--> statement-breakpoint
UPDATE "event_subscriptions" SET "event" = 'account.deleted', "key" = 'account.deleted' || substr("key", 22) WHERE "event" = 'agent_account.deleted';--> statement-breakpoint
UPDATE "project_events" SET "name" = 'account.deleted' WHERE "name" = 'agent_account.deleted';
