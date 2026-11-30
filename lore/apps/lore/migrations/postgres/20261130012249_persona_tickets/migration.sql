CREATE TABLE "persona_tickets" (
	"id" uuid PRIMARY KEY,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"project_id" integer NOT NULL,
	"persona_id" integer NOT NULL,
	"instance_id" uuid NOT NULL,
	"caller_id" uuid,
	"jti" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE INDEX "persona_tickets_project_id_created_at_idx" ON "persona_tickets" ("project_id","created_at");--> statement-breakpoint
CREATE INDEX "persona_tickets_persona_id_idx" ON "persona_tickets" ("persona_id");--> statement-breakpoint
CREATE UNIQUE INDEX "persona_tickets_jti_idx" ON "persona_tickets" ("jti");--> statement-breakpoint
ALTER TABLE "persona_tickets" ADD CONSTRAINT "persona_tickets_project_id_projects_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE;--> statement-breakpoint
-- Persona sign-in: `persona:signin` reaches the ranks and API keys that are
-- stored rows. Default Members get it from code; stored Admin and customised
-- ranks, and API keys, are never reseeded, so without this they could write
-- personas and not sign in as one. Wherever `persona:write` is.
UPDATE "organization_ranks" SET "permissions" = array_append("permissions", 'persona:signin')
WHERE ('persona:write' = ANY("permissions")) AND NOT 'persona:signin' = ANY("permissions");--> statement-breakpoint
UPDATE "api_keys" SET "permissions" = array_append("permissions", 'persona:signin')
WHERE ('persona:write' = ANY("permissions")) AND NOT 'persona:signin' = ANY("permissions");
