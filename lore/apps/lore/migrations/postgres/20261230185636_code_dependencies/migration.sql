CREATE TABLE "code_dependencies" (
	"id" uuid PRIMARY KEY,
	"repository_id" integer NOT NULL,
	"commit_sha" text,
	"state" text NOT NULL,
	"manager" text,
	"lockfile" text,
	"major" integer DEFAULT 0 NOT NULL,
	"minor" integer DEFAULT 0 NOT NULL,
	"patch" integer DEFAULT 0 NOT NULL,
	"total" integer DEFAULT 0 NOT NULL,
	"packages" jsonb NOT NULL,
	"checked_at" timestamp with time zone,
	"refresh_requested_at" timestamp with time zone,
	"refresh_served_at" timestamp with time zone
);
--> statement-breakpoint
CREATE UNIQUE INDEX "code_dependencies_repository_id_idx" ON "code_dependencies" ("repository_id");--> statement-breakpoint
ALTER TABLE "code_dependencies" ADD CONSTRAINT "code_dependencies_repository_id_code_repositories_id_fkey" FOREIGN KEY ("repository_id") REFERENCES "code_repositories"("id") ON DELETE CASCADE;