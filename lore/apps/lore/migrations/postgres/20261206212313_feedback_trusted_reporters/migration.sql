CREATE TABLE "feedback_trusted_reporters" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "feedback_trusted_reporters_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"project_id" integer NOT NULL,
	"user_id" uuid NOT NULL,
	"trusted_by" uuid
);
--> statement-breakpoint
CREATE UNIQUE INDEX "feedback_trusted_reporters_project_id_user_id_idx" ON "feedback_trusted_reporters" ("project_id","user_id");--> statement-breakpoint
ALTER TABLE "feedback_trusted_reporters" ADD CONSTRAINT "feedback_trusted_reporters_project_id_projects_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "feedback_trusted_reporters" ADD CONSTRAINT "feedback_trusted_reporters_user_id_users_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "feedback_trusted_reporters" ADD CONSTRAINT "feedback_trusted_reporters_trusted_by_users_id_fkey" FOREIGN KEY ("trusted_by") REFERENCES "users"("id") ON DELETE SET NULL;