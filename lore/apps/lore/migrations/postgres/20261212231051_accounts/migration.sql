-- Accounts (#E206, folio #F1596): every external provider's credential a
-- project holds, by capability, beside the agent accounts and Cloudflare
-- hosts they replace (both stay until #E207). Additive: two new tables, no
-- rebuild. Stored ranks and API keys are never reseeded, so the account
-- permissions are mapped from what each one holds (review decision 12):
-- account:read from agent_account:read or host:read, account:manage from
-- agent_account:manage or host:create/update/delete, account:lend from
-- agent_account:manage (today's lending permission) or host:lend. Safe to
-- run twice.
CREATE TABLE "account_projects" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "account_projects_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"account_id" uuid NOT NULL,
	"project_id" integer NOT NULL,
	"created_by" uuid,
	"capabilities" text[],
	"default_for" text[] DEFAULT '{}'::text[] NOT NULL
);
--> statement-breakpoint
CREATE TABLE "accounts" (
	"id" uuid PRIMARY KEY,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"project_id" integer NOT NULL,
	"created_by" uuid,
	"name" text NOT NULL,
	"provider" text NOT NULL,
	"capabilities" text[] NOT NULL,
	"config" jsonb DEFAULT '{}' NOT NULL,
	"secret" text,
	"secret_key_version" integer,
	"hint" text,
	"status" text DEFAULT 'active' NOT NULL,
	"status_message" text,
	"expires_at" text,
	"last_verified_at" text,
	"last_used_at" text,
	"revoked_at" text
);
--> statement-breakpoint
CREATE UNIQUE INDEX "account_projects_account_id_project_id_idx" ON "account_projects" ("account_id","project_id");--> statement-breakpoint
CREATE INDEX "account_projects_project_id_idx" ON "account_projects" ("project_id");--> statement-breakpoint
CREATE UNIQUE INDEX "accounts_project_id_name_idx" ON "accounts" ("project_id","name");--> statement-breakpoint
ALTER TABLE "account_projects" ADD CONSTRAINT "account_projects_account_id_accounts_id_fkey" FOREIGN KEY ("account_id") REFERENCES "accounts"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "account_projects" ADD CONSTRAINT "account_projects_project_id_projects_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "account_projects" ADD CONSTRAINT "account_projects_created_by_users_id_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "accounts" ADD CONSTRAINT "accounts_project_id_projects_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "accounts" ADD CONSTRAINT "accounts_created_by_users_id_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE SET NULL;--> statement-breakpoint
UPDATE "organization_ranks" SET "permissions" = array_append("permissions", 'account:read')
WHERE ('agent_account:read' = ANY("permissions") OR 'host:read' = ANY("permissions")) AND NOT 'account:read' = ANY("permissions");--> statement-breakpoint
UPDATE "organization_ranks" SET "permissions" = array_append("permissions", 'account:manage')
WHERE ('agent_account:manage' = ANY("permissions") OR 'host:create' = ANY("permissions") OR 'host:update' = ANY("permissions") OR 'host:delete' = ANY("permissions")) AND NOT 'account:manage' = ANY("permissions");--> statement-breakpoint
UPDATE "organization_ranks" SET "permissions" = array_append("permissions", 'account:lend')
WHERE ('agent_account:manage' = ANY("permissions") OR 'host:lend' = ANY("permissions")) AND NOT 'account:lend' = ANY("permissions");--> statement-breakpoint
UPDATE "api_keys" SET "permissions" = array_append("permissions", 'account:read')
WHERE ('agent_account:read' = ANY("permissions") OR 'host:read' = ANY("permissions")) AND NOT 'account:read' = ANY("permissions");--> statement-breakpoint
UPDATE "api_keys" SET "permissions" = array_append("permissions", 'account:manage')
WHERE ('agent_account:manage' = ANY("permissions") OR 'host:create' = ANY("permissions") OR 'host:update' = ANY("permissions") OR 'host:delete' = ANY("permissions")) AND NOT 'account:manage' = ANY("permissions");--> statement-breakpoint
UPDATE "api_keys" SET "permissions" = array_append("permissions", 'account:lend')
WHERE ('agent_account:manage' = ANY("permissions") OR 'host:lend' = ANY("permissions")) AND NOT 'account:lend' = ANY("permissions");
