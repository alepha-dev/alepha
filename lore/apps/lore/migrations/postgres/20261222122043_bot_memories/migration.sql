CREATE TABLE "bot_memories" (
	"id" uuid PRIMARY KEY,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"project_id" integer NOT NULL,
	"handle" text NOT NULL,
	"folio_id" uuid NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "bot_memories_project_id_handle_idx" ON "bot_memories" ("project_id","handle");--> statement-breakpoint
ALTER TABLE "bot_memories" ADD CONSTRAINT "bot_memories_project_id_projects_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE;