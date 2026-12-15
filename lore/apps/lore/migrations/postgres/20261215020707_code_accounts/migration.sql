-- Code accounts (#E208, #Q4969): repositories and pull requests keyed by
-- their forge; every row written before is GitHub's.
ALTER TABLE "pull_requests" RENAME COLUMN "github_id" TO "external_id";--> statement-breakpoint
DROP INDEX "project_repositories_repository_id_idx";--> statement-breakpoint
DROP INDEX "pull_requests_repository_id_number_idx";--> statement-breakpoint
ALTER TABLE "project_repositories" ADD COLUMN "code_account_id" uuid;--> statement-breakpoint
ALTER TABLE "project_repositories" ADD COLUMN "code_provider" text DEFAULT 'github' NOT NULL;--> statement-breakpoint
ALTER TABLE "project_repositories" ADD COLUMN "base_url" text DEFAULT 'https://github.com' NOT NULL;--> statement-breakpoint
ALTER TABLE "project_repositories" ADD COLUMN "full_path" text;--> statement-breakpoint
UPDATE "project_repositories" SET "full_path" = "owner" || '/' || "name";--> statement-breakpoint
ALTER TABLE "project_repositories" ALTER COLUMN "full_path" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "project_repositories" ADD COLUMN "hook_id" text;--> statement-breakpoint
ALTER TABLE "project_repositories" ADD COLUMN "webhook_secret_hash" text;--> statement-breakpoint
ALTER TABLE "projects" ADD COLUMN "repository_provider" text;--> statement-breakpoint
UPDATE "projects" SET "repository_provider" = 'github' WHERE "id" IN (SELECT "project_id" FROM "project_repositories" WHERE "disconnected_at" IS NULL);--> statement-breakpoint
ALTER TABLE "pull_requests" ADD COLUMN "code_provider" text DEFAULT 'github' NOT NULL;--> statement-breakpoint
ALTER TABLE "pull_requests" ADD COLUMN "base_url" text DEFAULT 'https://github.com' NOT NULL;--> statement-breakpoint
ALTER TABLE "project_repositories" ALTER COLUMN "installation_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "pull_requests" ALTER COLUMN "external_id" DROP NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "project_repositories_code_provider_base_url_repository_id_idx" ON "project_repositories" ("code_provider","base_url","repository_id");--> statement-breakpoint
CREATE INDEX "project_repositories_code_account_id_idx" ON "project_repositories" ("code_account_id");--> statement-breakpoint
CREATE UNIQUE INDEX "project_repositories_hook_id_idx" ON "project_repositories" ("hook_id");--> statement-breakpoint
CREATE UNIQUE INDEX "pull_requests_code_provider_base_url_repository_id_number_idx" ON "pull_requests" ("code_provider","base_url","repository_id","number");--> statement-breakpoint
ALTER TABLE "project_repositories" ADD CONSTRAINT "project_repositories_code_account_id_accounts_id_fkey" FOREIGN KEY ("code_account_id") REFERENCES "accounts"("id") ON DELETE SET NULL;