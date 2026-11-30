-- Agent accounts (#Q4635, epic #E187): `agent_account:read` reaches the stored
-- ranks and API keys that hold `host:read`, and `agent_account:manage` the
-- ones that hold `host:update` (review decision of 2026-11-30): stored rows
-- are never reseeded.
CREATE TABLE "agent_account_projects" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "agent_account_projects_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"account_id" uuid NOT NULL,
	"project_id" integer NOT NULL,
	"created_by" uuid
);
--> statement-breakpoint
CREATE TABLE "agent_accounts" (
	"id" uuid PRIMARY KEY,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"project_id" integer NOT NULL,
	"created_by" uuid,
	"name" text NOT NULL,
	"agent" text NOT NULL,
	"kind" text NOT NULL,
	"secret" text NOT NULL,
	"secret_key_version" integer NOT NULL,
	"hint" text NOT NULL,
	"last_used_at" text,
	"revoked_at" text
);
--> statement-breakpoint
CREATE UNIQUE INDEX "agent_account_projects_account_id_project_id_idx" ON "agent_account_projects" ("account_id","project_id");--> statement-breakpoint
CREATE INDEX "agent_account_projects_project_id_idx" ON "agent_account_projects" ("project_id");--> statement-breakpoint
CREATE UNIQUE INDEX "agent_accounts_project_id_name_idx" ON "agent_accounts" ("project_id","name");--> statement-breakpoint
ALTER TABLE "agent_account_projects" ADD CONSTRAINT "agent_account_projects_account_id_agent_accounts_id_fkey" FOREIGN KEY ("account_id") REFERENCES "agent_accounts"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "agent_account_projects" ADD CONSTRAINT "agent_account_projects_project_id_projects_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "agent_account_projects" ADD CONSTRAINT "agent_account_projects_created_by_users_id_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "agent_accounts" ADD CONSTRAINT "agent_accounts_project_id_projects_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "agent_accounts" ADD CONSTRAINT "agent_accounts_created_by_users_id_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE SET NULL;--> statement-breakpoint
UPDATE "organization_ranks" SET "permissions" = array_append("permissions", 'agent_account:read')
WHERE ('host:read' = ANY("permissions")) AND NOT 'agent_account:read' = ANY("permissions");--> statement-breakpoint
UPDATE "organization_ranks" SET "permissions" = array_append("permissions", 'agent_account:manage')
WHERE ('host:update' = ANY("permissions")) AND NOT 'agent_account:manage' = ANY("permissions");--> statement-breakpoint
UPDATE "api_keys" SET "permissions" = array_append("permissions", 'agent_account:read')
WHERE ('host:read' = ANY("permissions")) AND NOT 'agent_account:read' = ANY("permissions");--> statement-breakpoint
UPDATE "api_keys" SET "permissions" = array_append("permissions", 'agent_account:manage')
WHERE ('host:update' = ANY("permissions")) AND NOT 'agent_account:manage' = ANY("permissions");
