-- Machines (#Q4945, epic #E205): the tables of the TypeScript Bay, and a
-- nullable machine_id beside every host_id it succeeds. Additive: new
-- tables and nullable columns, no rebuild, nothing in hosts touched.
CREATE TABLE "machine_commands" (
	"id" uuid PRIMARY KEY,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"machine_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"payload" jsonb NOT NULL,
	"requested_by" uuid,
	"timeout_seconds" integer NOT NULL,
	"sent_at" text,
	"running_at" text,
	"finished_at" text,
	"step" text,
	"reason" text,
	"result_file_id" uuid
);
--> statement-breakpoint
CREATE TABLE "machine_events" (
	"id" uuid PRIMARY KEY,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"machine_id" uuid NOT NULL,
	"event_id" text NOT NULL,
	"kind" text NOT NULL,
	"at" text NOT NULL,
	"data" jsonb
);
--> statement-breakpoint
CREATE TABLE "machine_inventories" (
	"id" uuid PRIMARY KEY,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"machine_id" uuid NOT NULL,
	"at" text NOT NULL,
	"data" jsonb NOT NULL
);
--> statement-breakpoint
CREATE TABLE "machine_projects" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "machine_projects_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"machine_id" uuid NOT NULL,
	"project_id" integer NOT NULL,
	"created_by" uuid
);
--> statement-breakpoint
CREATE TABLE "machine_stats" (
	"id" uuid PRIMARY KEY,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"machine_id" uuid NOT NULL,
	"at" text NOT NULL,
	"gauges" jsonb NOT NULL
);
--> statement-breakpoint
CREATE TABLE "machines" (
	"id" uuid PRIMARY KEY,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"project_id" integer NOT NULL,
	"created_by" uuid,
	"slug" text NOT NULL,
	"label" text,
	"secret_hash" text,
	"secret_prefix" text,
	"enrolment_hash" text,
	"enrolment_expires_at" text,
	"connected_at" text,
	"disconnected_at" text,
	"connection_id" text,
	"last_seen_at" text,
	"public_ip" text,
	"version" text,
	"platform" text,
	"arch" text,
	"modules" text[],
	"config" jsonb,
	"config_secrets" text,
	"config_revision" integer,
	"config_ack_revision" integer,
	"config_error" text,
	"offline_since" text,
	"expires_at" text
);
--> statement-breakpoint
ALTER TABLE "app_instances" ADD COLUMN "machine_id" uuid;--> statement-breakpoint
ALTER TABLE "chat_sessions" ADD COLUMN "machine_id" uuid;--> statement-breakpoint
ALTER TABLE "host_jobs" ADD COLUMN "machine_id" uuid;--> statement-breakpoint
ALTER TABLE "projects" ADD COLUMN "default_machine_id" uuid;--> statement-breakpoint
ALTER TABLE "projects" ADD COLUMN "default_deploy_machine_id" uuid;--> statement-breakpoint
ALTER TABLE "stack_environments" ADD COLUMN "machine_id" uuid;--> statement-breakpoint
ALTER TABLE "stacks" ADD COLUMN "machine_id" uuid;--> statement-breakpoint
CREATE INDEX "machine_commands_machine_id_status_idx" ON "machine_commands" ("machine_id","status");--> statement-breakpoint
CREATE INDEX "machine_commands_machine_id_created_at_idx" ON "machine_commands" ("machine_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "machine_events_machine_id_event_id_idx" ON "machine_events" ("machine_id","event_id");--> statement-breakpoint
CREATE INDEX "machine_events_machine_id_at_idx" ON "machine_events" ("machine_id","at");--> statement-breakpoint
CREATE UNIQUE INDEX "machine_inventories_machine_id_idx" ON "machine_inventories" ("machine_id");--> statement-breakpoint
CREATE UNIQUE INDEX "machine_projects_machine_id_project_id_idx" ON "machine_projects" ("machine_id","project_id");--> statement-breakpoint
CREATE INDEX "machine_projects_project_id_idx" ON "machine_projects" ("project_id");--> statement-breakpoint
CREATE INDEX "machine_stats_machine_id_at_idx" ON "machine_stats" ("machine_id","at");--> statement-breakpoint
CREATE UNIQUE INDEX "machines_project_id_slug_idx" ON "machines" ("project_id","slug");--> statement-breakpoint
CREATE UNIQUE INDEX "machines_secret_hash_idx" ON "machines" ("secret_hash");--> statement-breakpoint
CREATE UNIQUE INDEX "machines_enrolment_hash_idx" ON "machines" ("enrolment_hash");--> statement-breakpoint
ALTER TABLE "app_instances" ADD CONSTRAINT "app_instances_machine_id_machines_id_fkey" FOREIGN KEY ("machine_id") REFERENCES "machines"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "machine_commands" ADD CONSTRAINT "machine_commands_machine_id_machines_id_fkey" FOREIGN KEY ("machine_id") REFERENCES "machines"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "machine_commands" ADD CONSTRAINT "machine_commands_requested_by_users_id_fkey" FOREIGN KEY ("requested_by") REFERENCES "users"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "machine_events" ADD CONSTRAINT "machine_events_machine_id_machines_id_fkey" FOREIGN KEY ("machine_id") REFERENCES "machines"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "machine_inventories" ADD CONSTRAINT "machine_inventories_machine_id_machines_id_fkey" FOREIGN KEY ("machine_id") REFERENCES "machines"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "machine_projects" ADD CONSTRAINT "machine_projects_machine_id_machines_id_fkey" FOREIGN KEY ("machine_id") REFERENCES "machines"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "machine_projects" ADD CONSTRAINT "machine_projects_project_id_projects_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "machine_projects" ADD CONSTRAINT "machine_projects_created_by_users_id_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "machine_stats" ADD CONSTRAINT "machine_stats_machine_id_machines_id_fkey" FOREIGN KEY ("machine_id") REFERENCES "machines"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "machines" ADD CONSTRAINT "machines_project_id_projects_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE RESTRICT;--> statement-breakpoint
ALTER TABLE "machines" ADD CONSTRAINT "machines_created_by_users_id_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "stack_environments" ADD CONSTRAINT "stack_environments_machine_id_machines_id_fkey" FOREIGN KEY ("machine_id") REFERENCES "machines"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "stacks" ADD CONSTRAINT "stacks_machine_id_machines_id_fkey" FOREIGN KEY ("machine_id") REFERENCES "machines"("id") ON DELETE SET NULL;