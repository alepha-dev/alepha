-- Machines (#E205, #Q4951): the `machine:*` permissions reach the ranks and
-- API keys that are stored rows. Default Members get `machine:read` from code;
-- stored ranks and API keys are never reseeded, so each gets the machine
-- permission matching the host one it holds. Safe to run twice.
UPDATE `organization_ranks` SET `permissions` = json_insert(`permissions`, '$[#]', 'machine:read')
WHERE (EXISTS (SELECT 1 FROM json_each(`permissions`) WHERE value = 'host:read'))
  AND NOT EXISTS (SELECT 1 FROM json_each(`permissions`) WHERE value = 'machine:read');
--> statement-breakpoint
UPDATE `organization_ranks` SET `permissions` = json_insert(`permissions`, '$[#]', 'machine:create')
WHERE (EXISTS (SELECT 1 FROM json_each(`permissions`) WHERE value = 'host:create'))
  AND NOT EXISTS (SELECT 1 FROM json_each(`permissions`) WHERE value = 'machine:create');
--> statement-breakpoint
UPDATE `organization_ranks` SET `permissions` = json_insert(`permissions`, '$[#]', 'machine:update')
WHERE (EXISTS (SELECT 1 FROM json_each(`permissions`) WHERE value = 'host:update'))
  AND NOT EXISTS (SELECT 1 FROM json_each(`permissions`) WHERE value = 'machine:update');
--> statement-breakpoint
UPDATE `organization_ranks` SET `permissions` = json_insert(`permissions`, '$[#]', 'machine:delete')
WHERE (EXISTS (SELECT 1 FROM json_each(`permissions`) WHERE value = 'host:delete'))
  AND NOT EXISTS (SELECT 1 FROM json_each(`permissions`) WHERE value = 'machine:delete');
--> statement-breakpoint
UPDATE `organization_ranks` SET `permissions` = json_insert(`permissions`, '$[#]', 'machine:lend')
WHERE (EXISTS (SELECT 1 FROM json_each(`permissions`) WHERE value = 'host:lend'))
  AND NOT EXISTS (SELECT 1 FROM json_each(`permissions`) WHERE value = 'machine:lend');
--> statement-breakpoint
UPDATE `organization_ranks` SET `permissions` = json_insert(`permissions`, '$[#]', 'machine:*')
WHERE (EXISTS (SELECT 1 FROM json_each(`permissions`) WHERE value = 'host:*'))
  AND NOT EXISTS (SELECT 1 FROM json_each(`permissions`) WHERE value = 'machine:*');
--> statement-breakpoint
UPDATE `api_keys` SET `permissions` = json_insert(`permissions`, '$[#]', 'machine:read')
WHERE (EXISTS (SELECT 1 FROM json_each(`permissions`) WHERE value = 'host:read'))
  AND NOT EXISTS (SELECT 1 FROM json_each(`permissions`) WHERE value = 'machine:read');
--> statement-breakpoint
UPDATE `api_keys` SET `permissions` = json_insert(`permissions`, '$[#]', 'machine:create')
WHERE (EXISTS (SELECT 1 FROM json_each(`permissions`) WHERE value = 'host:create'))
  AND NOT EXISTS (SELECT 1 FROM json_each(`permissions`) WHERE value = 'machine:create');
--> statement-breakpoint
UPDATE `api_keys` SET `permissions` = json_insert(`permissions`, '$[#]', 'machine:update')
WHERE (EXISTS (SELECT 1 FROM json_each(`permissions`) WHERE value = 'host:update'))
  AND NOT EXISTS (SELECT 1 FROM json_each(`permissions`) WHERE value = 'machine:update');
--> statement-breakpoint
UPDATE `api_keys` SET `permissions` = json_insert(`permissions`, '$[#]', 'machine:delete')
WHERE (EXISTS (SELECT 1 FROM json_each(`permissions`) WHERE value = 'host:delete'))
  AND NOT EXISTS (SELECT 1 FROM json_each(`permissions`) WHERE value = 'machine:delete');
--> statement-breakpoint
UPDATE `api_keys` SET `permissions` = json_insert(`permissions`, '$[#]', 'machine:lend')
WHERE (EXISTS (SELECT 1 FROM json_each(`permissions`) WHERE value = 'host:lend'))
  AND NOT EXISTS (SELECT 1 FROM json_each(`permissions`) WHERE value = 'machine:lend');
--> statement-breakpoint
UPDATE `api_keys` SET `permissions` = json_insert(`permissions`, '$[#]', 'machine:*')
WHERE (EXISTS (SELECT 1 FROM json_each(`permissions`) WHERE value = 'host:*'))
  AND NOT EXISTS (SELECT 1 FROM json_each(`permissions`) WHERE value = 'machine:*');
