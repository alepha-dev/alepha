CREATE TABLE "analytics_machine_gauges_raw" (
	"time_bucket" text NOT NULL,
	"machine_id" uuid NOT NULL,
	"cpu" double precision NOT NULL,
	"cpu_samples" double precision NOT NULL,
	"memory" double precision NOT NULL,
	"memory_used" double precision NOT NULL,
	"memory_total" double precision NOT NULL,
	"memory_samples" double precision NOT NULL,
	"disk" double precision NOT NULL,
	"disk_used" double precision NOT NULL,
	"disk_total" double precision NOT NULL,
	"disk_samples" double precision NOT NULL,
	"load1" double precision NOT NULL,
	"load5" double precision NOT NULL,
	"load15" double precision NOT NULL,
	"load_samples" double precision NOT NULL,
	"swap_used" double precision NOT NULL,
	"swap_total" double precision NOT NULL,
	"swap_samples" double precision NOT NULL
);
--> statement-breakpoint
CREATE TABLE "analytics_machine_gauges_rolled" (
	"time_bucket" text NOT NULL,
	"machine_id" uuid NOT NULL,
	"cpu" double precision NOT NULL,
	"cpu_samples" double precision NOT NULL,
	"memory" double precision NOT NULL,
	"memory_used" double precision NOT NULL,
	"memory_total" double precision NOT NULL,
	"memory_samples" double precision NOT NULL,
	"disk" double precision NOT NULL,
	"disk_used" double precision NOT NULL,
	"disk_total" double precision NOT NULL,
	"disk_samples" double precision NOT NULL,
	"load1" double precision NOT NULL,
	"load5" double precision NOT NULL,
	"load15" double precision NOT NULL,
	"load_samples" double precision NOT NULL,
	"swap_used" double precision NOT NULL,
	"swap_total" double precision NOT NULL,
	"swap_samples" double precision NOT NULL
);
--> statement-breakpoint
-- alepha-allow-drop-table: a leaf (#Q5310): the raw frames moved to the machine_gauges dataset and the current reading to machines.gauges; losing the old history is accepted (pre-v1)
DROP TABLE "machine_stats";--> statement-breakpoint
-- alepha-allow-drop-table: a leaf (#Q5310): its machine's hourly roll-up moved to the machine_gauges dataset, and losing the old history is accepted (pre-v1)
DROP TABLE "machine_stat_hours";--> statement-breakpoint
ALTER TABLE "machines" ADD COLUMN "gauges" jsonb;--> statement-breakpoint
ALTER TABLE "machines" ADD COLUMN "gauges_at" text;--> statement-breakpoint
ALTER TABLE "hosts" DROP COLUMN "collect_series";--> statement-breakpoint
CREATE UNIQUE INDEX "analytics_machine_gauges_raw_time_bucket_machine_id_idx" ON "analytics_machine_gauges_raw" ("time_bucket","machine_id");--> statement-breakpoint
CREATE UNIQUE INDEX "analytics_machine_gauges_rolled_time_bucket_machine_id_idx" ON "analytics_machine_gauges_rolled" ("time_bucket","machine_id");--> statement-breakpoint
ALTER TABLE "analytics_machine_gauges_raw" ADD CONSTRAINT "analytics_machine_gauges_raw_machine_id_machines_id_fkey" FOREIGN KEY ("machine_id") REFERENCES "machines"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "analytics_machine_gauges_rolled" ADD CONSTRAINT "analytics_machine_gauges_rolled_machine_id_machines_id_fkey" FOREIGN KEY ("machine_id") REFERENCES "machines"("id") ON DELETE CASCADE;