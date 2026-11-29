CREATE TABLE "parameters" (
	"id" uuid PRIMARY KEY,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"name" text NOT NULL,
	"content" jsonb NOT NULL,
	"schema_hash" text NOT NULL,
	"activation_date" timestamp with time zone NOT NULL,
	"version" integer NOT NULL,
	"change_description" text,
	"tags" text[],
	"creator_id" uuid,
	"creator_name" text,
	"previous_content" jsonb,
	"migration_log" text
);
--> statement-breakpoint
CREATE INDEX "parameters_name_activation_date_idx" ON "parameters" ("name","activation_date");--> statement-breakpoint
CREATE UNIQUE INDEX "parameters_name_version_idx" ON "parameters" ("name","version");--> statement-breakpoint
CREATE INDEX "parameters_activation_date_idx" ON "parameters" ("activation_date");