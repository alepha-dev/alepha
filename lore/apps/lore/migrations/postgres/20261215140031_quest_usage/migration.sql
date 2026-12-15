-- What working a quest cost (#Q5134, #E212): one new table, additive.
CREATE TABLE "quest_usage" (
	"id" uuid PRIMARY KEY,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"project_id" integer NOT NULL,
	"quest_id" integer NOT NULL,
	"agent" text NOT NULL,
	"model" text,
	"input_tokens" integer,
	"output_tokens" integer,
	"cache_read_tokens" integer,
	"cache_write_tokens" integer,
	"requests" integer,
	"turns" integer,
	"duration_sec" integer,
	"cost_usd" double precision,
	"cost_kind" text NOT NULL,
	"source" text NOT NULL,
	"author_id" uuid,
	"job_id" uuid,
	"price_ref" text
);
--> statement-breakpoint
CREATE INDEX "quest_usage_quest_id_created_at_idx" ON "quest_usage" ("quest_id","created_at");--> statement-breakpoint
CREATE INDEX "quest_usage_project_id_created_at_idx" ON "quest_usage" ("project_id","created_at");--> statement-breakpoint
CREATE INDEX "quest_usage_job_id_idx" ON "quest_usage" ("job_id");--> statement-breakpoint
ALTER TABLE "quest_usage" ADD CONSTRAINT "quest_usage_project_id_projects_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "quest_usage" ADD CONSTRAINT "quest_usage_quest_id_quests_id_fkey" FOREIGN KEY ("quest_id") REFERENCES "quests"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "quest_usage" ADD CONSTRAINT "quest_usage_author_id_users_id_fkey" FOREIGN KEY ("author_id") REFERENCES "users"("id") ON DELETE SET NULL;