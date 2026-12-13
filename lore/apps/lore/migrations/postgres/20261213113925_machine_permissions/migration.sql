-- Machines (#E205, #Q4951): the `machine:*` permissions reach the ranks and
-- API keys that are stored rows. Default Members get `machine:read` from code;
-- stored ranks and API keys are never reseeded, so each gets the machine
-- permission matching the host one it holds. Safe to run twice.
UPDATE "organization_ranks" SET "permissions" = array_append("permissions", 'machine:read')
WHERE ('host:read' = ANY("permissions")) AND NOT 'machine:read' = ANY("permissions");
--> statement-breakpoint
UPDATE "organization_ranks" SET "permissions" = array_append("permissions", 'machine:create')
WHERE ('host:create' = ANY("permissions")) AND NOT 'machine:create' = ANY("permissions");
--> statement-breakpoint
UPDATE "organization_ranks" SET "permissions" = array_append("permissions", 'machine:update')
WHERE ('host:update' = ANY("permissions")) AND NOT 'machine:update' = ANY("permissions");
--> statement-breakpoint
UPDATE "organization_ranks" SET "permissions" = array_append("permissions", 'machine:delete')
WHERE ('host:delete' = ANY("permissions")) AND NOT 'machine:delete' = ANY("permissions");
--> statement-breakpoint
UPDATE "organization_ranks" SET "permissions" = array_append("permissions", 'machine:lend')
WHERE ('host:lend' = ANY("permissions")) AND NOT 'machine:lend' = ANY("permissions");
--> statement-breakpoint
UPDATE "organization_ranks" SET "permissions" = array_append("permissions", 'machine:*')
WHERE ('host:*' = ANY("permissions")) AND NOT 'machine:*' = ANY("permissions");
--> statement-breakpoint
UPDATE "api_keys" SET "permissions" = array_append("permissions", 'machine:read')
WHERE ('host:read' = ANY("permissions")) AND NOT 'machine:read' = ANY("permissions");
--> statement-breakpoint
UPDATE "api_keys" SET "permissions" = array_append("permissions", 'machine:create')
WHERE ('host:create' = ANY("permissions")) AND NOT 'machine:create' = ANY("permissions");
--> statement-breakpoint
UPDATE "api_keys" SET "permissions" = array_append("permissions", 'machine:update')
WHERE ('host:update' = ANY("permissions")) AND NOT 'machine:update' = ANY("permissions");
--> statement-breakpoint
UPDATE "api_keys" SET "permissions" = array_append("permissions", 'machine:delete')
WHERE ('host:delete' = ANY("permissions")) AND NOT 'machine:delete' = ANY("permissions");
--> statement-breakpoint
UPDATE "api_keys" SET "permissions" = array_append("permissions", 'machine:lend')
WHERE ('host:lend' = ANY("permissions")) AND NOT 'machine:lend' = ANY("permissions");
--> statement-breakpoint
UPDATE "api_keys" SET "permissions" = array_append("permissions", 'machine:*')
WHERE ('host:*' = ANY("permissions")) AND NOT 'machine:*' = ANY("permissions");
