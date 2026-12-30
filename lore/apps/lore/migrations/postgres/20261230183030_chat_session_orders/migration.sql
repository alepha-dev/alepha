CREATE TABLE "chat_session_orders" (
	"id" uuid PRIMARY KEY,
	"project_id" integer NOT NULL,
	"user_id" uuid NOT NULL,
	"pins" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "chat_session_orders_project_id_user_id_idx" ON "chat_session_orders" ("project_id","user_id");--> statement-breakpoint
CREATE INDEX "chat_session_orders_user_id_idx" ON "chat_session_orders" ("user_id");--> statement-breakpoint
ALTER TABLE "chat_session_orders" ADD CONSTRAINT "chat_session_orders_project_id_projects_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "chat_session_orders" ADD CONSTRAINT "chat_session_orders_user_id_users_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE;