CREATE TABLE "code_ci_pipelines" (
	"id" uuid PRIMARY KEY,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"project_id" integer NOT NULL,
	"repository_id" integer NOT NULL,
	"slug" text NOT NULL,
	"name" text NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"triggers" jsonb NOT NULL,
	"jobs" jsonb NOT NULL,
	"updated_by" uuid
);
--> statement-breakpoint
CREATE TABLE "code_ci_secrets" (
	"id" uuid PRIMARY KEY,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"project_id" integer NOT NULL,
	"name" text NOT NULL,
	"sealed_value" text NOT NULL,
	"key_version" integer DEFAULT 1 NOT NULL,
	"protected_only" boolean DEFAULT true NOT NULL,
	"updated_by" uuid
);
--> statement-breakpoint
CREATE UNIQUE INDEX "code_ci_pipelines_repository_id_slug_idx" ON "code_ci_pipelines" ("repository_id","slug");--> statement-breakpoint
CREATE INDEX "code_ci_pipelines_project_id_repository_id_idx" ON "code_ci_pipelines" ("project_id","repository_id");--> statement-breakpoint
CREATE UNIQUE INDEX "code_ci_secrets_project_id_name_idx" ON "code_ci_secrets" ("project_id","name");--> statement-breakpoint
ALTER TABLE "code_ci_pipelines" ADD CONSTRAINT "code_ci_pipelines_project_id_projects_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "code_ci_pipelines" ADD CONSTRAINT "code_ci_pipelines_repository_id_code_repositories_id_fkey" FOREIGN KEY ("repository_id") REFERENCES "code_repositories"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "code_ci_pipelines" ADD CONSTRAINT "code_ci_pipelines_updated_by_users_id_fkey" FOREIGN KEY ("updated_by") REFERENCES "users"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "code_ci_secrets" ADD CONSTRAINT "code_ci_secrets_project_id_projects_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "code_ci_secrets" ADD CONSTRAINT "code_ci_secrets_updated_by_users_id_fkey" FOREIGN KEY ("updated_by") REFERENCES "users"("id") ON DELETE SET NULL;