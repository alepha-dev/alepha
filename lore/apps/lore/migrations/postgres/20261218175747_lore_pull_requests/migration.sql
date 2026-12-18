CREATE TABLE "code_commit_statuses" (
	"id" uuid PRIMARY KEY,
	"repository_id" integer NOT NULL,
	"sha" text NOT NULL,
	"context" text NOT NULL,
	"state" text NOT NULL,
	"description" text,
	"target_url" text,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "code_pull_request_comments" (
	"id" uuid PRIMARY KEY,
	"pull_request_id" uuid NOT NULL,
	"author_id" uuid,
	"body" text NOT NULL,
	"parent_id" uuid,
	"path" text,
	"side" text,
	"line" integer,
	"commit_sha" text,
	"resolved_at" text,
	"resolved_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "code_pull_request_reviews" (
	"id" uuid PRIMARY KEY,
	"pull_request_id" uuid NOT NULL,
	"author_id" uuid,
	"state" text NOT NULL,
	"body" text,
	"commit_sha" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "code_pull_requests" (
	"id" uuid PRIMARY KEY,
	"project_id" integer NOT NULL,
	"repository_id" integer NOT NULL,
	"number" integer NOT NULL,
	"title" text NOT NULL,
	"body" text,
	"head_ref" text NOT NULL,
	"base_ref" text NOT NULL,
	"head_sha" text NOT NULL,
	"state" text NOT NULL,
	"mergeable_state" text,
	"merge_strategy" text,
	"merge_commit_sha" text,
	"author_id" uuid,
	"merged_by" uuid,
	"ready_at" text,
	"merged_at" text,
	"closed_at" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "code_commit_statuses_repository_id_sha_context_idx" ON "code_commit_statuses" ("repository_id","sha","context");--> statement-breakpoint
CREATE INDEX "code_commit_statuses_repository_id_sha_idx" ON "code_commit_statuses" ("repository_id","sha");--> statement-breakpoint
CREATE INDEX "code_pull_request_comments_pull_request_id_created_at_idx" ON "code_pull_request_comments" ("pull_request_id","created_at");--> statement-breakpoint
CREATE INDEX "code_pull_request_comments_parent_id_idx" ON "code_pull_request_comments" ("parent_id");--> statement-breakpoint
CREATE INDEX "code_pull_request_reviews_pull_request_id_created_at_idx" ON "code_pull_request_reviews" ("pull_request_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "code_pull_requests_repository_id_number_idx" ON "code_pull_requests" ("repository_id","number");--> statement-breakpoint
CREATE INDEX "code_pull_requests_repository_id_state_idx" ON "code_pull_requests" ("repository_id","state");--> statement-breakpoint
CREATE INDEX "code_pull_requests_repository_id_head_ref_idx" ON "code_pull_requests" ("repository_id","head_ref");--> statement-breakpoint
CREATE INDEX "code_pull_requests_project_id_state_idx" ON "code_pull_requests" ("project_id","state");--> statement-breakpoint
ALTER TABLE "code_commit_statuses" ADD CONSTRAINT "code_commit_statuses_repository_id_code_repositories_id_fkey" FOREIGN KEY ("repository_id") REFERENCES "code_repositories"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "code_commit_statuses" ADD CONSTRAINT "code_commit_statuses_created_by_users_id_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "code_pull_request_comments" ADD CONSTRAINT "code_pull_request_comments_NA3mtLRyLHOn_fkey" FOREIGN KEY ("pull_request_id") REFERENCES "code_pull_requests"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "code_pull_request_comments" ADD CONSTRAINT "code_pull_request_comments_author_id_users_id_fkey" FOREIGN KEY ("author_id") REFERENCES "users"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "code_pull_request_comments" ADD CONSTRAINT "code_pull_request_comments_YdrLxwXECW9A_fkey" FOREIGN KEY ("parent_id") REFERENCES "code_pull_request_comments"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "code_pull_request_comments" ADD CONSTRAINT "code_pull_request_comments_resolved_by_users_id_fkey" FOREIGN KEY ("resolved_by") REFERENCES "users"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "code_pull_request_reviews" ADD CONSTRAINT "code_pull_request_reviews_RuwfwDRobFzA_fkey" FOREIGN KEY ("pull_request_id") REFERENCES "code_pull_requests"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "code_pull_request_reviews" ADD CONSTRAINT "code_pull_request_reviews_author_id_users_id_fkey" FOREIGN KEY ("author_id") REFERENCES "users"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "code_pull_requests" ADD CONSTRAINT "code_pull_requests_project_id_projects_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "code_pull_requests" ADD CONSTRAINT "code_pull_requests_repository_id_code_repositories_id_fkey" FOREIGN KEY ("repository_id") REFERENCES "code_repositories"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "code_pull_requests" ADD CONSTRAINT "code_pull_requests_author_id_users_id_fkey" FOREIGN KEY ("author_id") REFERENCES "users"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "code_pull_requests" ADD CONSTRAINT "code_pull_requests_merged_by_users_id_fkey" FOREIGN KEY ("merged_by") REFERENCES "users"("id") ON DELETE SET NULL;