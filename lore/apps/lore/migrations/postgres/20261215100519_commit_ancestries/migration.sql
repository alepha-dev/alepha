-- Ancestry answers for recorded commits no stored set holds (#Q5184): one new table, additive.
CREATE TABLE "commit_ancestries" (
	"id" uuid PRIMARY KEY,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"project_id" integer NOT NULL,
	"commit_sha" text NOT NULL,
	"head_sha" text NOT NULL,
	"ancestor" boolean NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "commit_ancestries_project_id_head_sha_commit_sha_idx" ON "commit_ancestries" ("project_id","head_sha","commit_sha");--> statement-breakpoint
ALTER TABLE "commit_ancestries" ADD CONSTRAINT "commit_ancestries_project_id_projects_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE;
