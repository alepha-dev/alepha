CREATE TABLE `persona_tickets` (
	`id` text PRIMARY KEY,
	`created_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	`project_id` integer NOT NULL,
	`persona_id` integer NOT NULL,
	`instance_id` text NOT NULL,
	`caller_id` text,
	`jti` text NOT NULL,
	`expires_at` integer NOT NULL,
	CONSTRAINT `fk_persona_tickets_project_id_projects_id_fk` FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE INDEX `persona_tickets_project_id_created_at_idx` ON `persona_tickets` (`project_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `persona_tickets_persona_id_idx` ON `persona_tickets` (`persona_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `persona_tickets_jti_idx` ON `persona_tickets` (`jti`);--> statement-breakpoint
-- Persona sign-in: `persona:signin` reaches the ranks and API keys that are
-- stored rows. Default Members get it from code; stored Admin and customised
-- ranks, and API keys, are never reseeded, so without this they could write
-- personas and not sign in as one. Wherever `persona:write` is.
UPDATE `organization_ranks` SET `permissions` = json_insert(`permissions`, '$[#]', 'persona:signin')
WHERE (EXISTS (SELECT 1 FROM json_each(`permissions`) WHERE value = 'persona:write'))
  AND NOT EXISTS (SELECT 1 FROM json_each(`permissions`) WHERE value = 'persona:signin');--> statement-breakpoint
UPDATE `api_keys` SET `permissions` = json_insert(`permissions`, '$[#]', 'persona:signin')
WHERE (EXISTS (SELECT 1 FROM json_each(`permissions`) WHERE value = 'persona:write'))
  AND NOT EXISTS (SELECT 1 FROM json_each(`permissions`) WHERE value = 'persona:signin');
