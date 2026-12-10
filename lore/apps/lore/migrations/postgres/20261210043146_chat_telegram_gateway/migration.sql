CREATE TABLE "chat_telegram_bots" (
	"id" uuid PRIMARY KEY,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"project_id" integer NOT NULL,
	"bot_token_sealed" text NOT NULL,
	"webhook_secret_sealed" text NOT NULL,
	"credential_key_version" integer DEFAULT 1 NOT NULL,
	"bot_username" text,
	"default_agent" text,
	"enabled" boolean DEFAULT true NOT NULL,
	"webhook_url" text,
	"created_by" uuid
);
--> statement-breakpoint
CREATE TABLE "chat_telegram_links" (
	"id" uuid PRIMARY KEY,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"project_id" integer NOT NULL,
	"user_id" uuid NOT NULL,
	"telegram_chat_id" text,
	"telegram_user_id" text,
	"telegram_username" text,
	"link_code" text,
	"link_code_expires_at" timestamp with time zone,
	"linked_at" timestamp with time zone,
	"active_agent" text,
	"forward_prompt_replies" boolean DEFAULT true NOT NULL,
	"active_answer_id" uuid
);
--> statement-breakpoint
CREATE UNIQUE INDEX "chat_telegram_bots_project_id_idx" ON "chat_telegram_bots" ("project_id");--> statement-breakpoint
CREATE UNIQUE INDEX "chat_telegram_links_project_id_user_id_idx" ON "chat_telegram_links" ("project_id","user_id");--> statement-breakpoint
CREATE INDEX "chat_telegram_links_project_id_telegram_chat_id_idx" ON "chat_telegram_links" ("project_id","telegram_chat_id");--> statement-breakpoint
CREATE INDEX "chat_telegram_links_project_id_link_code_idx" ON "chat_telegram_links" ("project_id","link_code");--> statement-breakpoint
CREATE INDEX "chat_telegram_links_active_answer_id_idx" ON "chat_telegram_links" ("active_answer_id");--> statement-breakpoint
ALTER TABLE "chat_telegram_bots" ADD CONSTRAINT "chat_telegram_bots_project_id_projects_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "chat_telegram_bots" ADD CONSTRAINT "chat_telegram_bots_created_by_users_id_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "chat_telegram_links" ADD CONSTRAINT "chat_telegram_links_project_id_projects_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "chat_telegram_links" ADD CONSTRAINT "chat_telegram_links_user_id_users_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE;