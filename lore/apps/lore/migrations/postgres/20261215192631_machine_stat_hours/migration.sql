CREATE TABLE "machine_stat_hours" (
	"id" uuid PRIMARY KEY,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"machine_id" uuid NOT NULL,
	"hour" text NOT NULL,
	"count" integer NOT NULL,
	"gauges" jsonb NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "machine_stat_hours_machine_id_hour_idx" ON "machine_stat_hours" ("machine_id","hour");--> statement-breakpoint
ALTER TABLE "machine_stat_hours" ADD CONSTRAINT "machine_stat_hours_machine_id_machines_id_fkey" FOREIGN KEY ("machine_id") REFERENCES "machines"("id") ON DELETE CASCADE;