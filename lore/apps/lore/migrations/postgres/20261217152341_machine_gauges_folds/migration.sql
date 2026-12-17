-- Clear pre-fold rows (#Q5311): raw switches from 1h to 1m buckets and
-- gauge columns move from single sum values to *_sum/*_min/*_max folds;
-- keeping old rows would leave stale *_samples counts paired with NULL sums.
DELETE FROM "analytics_machine_gauges_raw";--> statement-breakpoint
DELETE FROM "analytics_machine_gauges_rolled";--> statement-breakpoint
CREATE TABLE "analytics_machine_gauges_1h" (
	"time_bucket" text NOT NULL,
	"machine_id" uuid NOT NULL,
	"cpu_sum" double precision,
	"cpu_min" double precision,
	"cpu_max" double precision,
	"cpu_samples" double precision NOT NULL,
	"memory_sum" double precision,
	"memory_min" double precision,
	"memory_max" double precision,
	"memory_used_sum" double precision,
	"memory_used_min" double precision,
	"memory_used_max" double precision,
	"memory_total_sum" double precision,
	"memory_total_min" double precision,
	"memory_total_max" double precision,
	"memory_samples" double precision NOT NULL,
	"disk_sum" double precision,
	"disk_min" double precision,
	"disk_max" double precision,
	"disk_used_sum" double precision,
	"disk_used_min" double precision,
	"disk_used_max" double precision,
	"disk_total_sum" double precision,
	"disk_total_min" double precision,
	"disk_total_max" double precision,
	"disk_samples" double precision NOT NULL,
	"load1_sum" double precision,
	"load1_min" double precision,
	"load1_max" double precision,
	"load5_sum" double precision,
	"load5_min" double precision,
	"load5_max" double precision,
	"load15_sum" double precision,
	"load15_min" double precision,
	"load15_max" double precision,
	"load_samples" double precision NOT NULL,
	"swap_used_sum" double precision,
	"swap_used_min" double precision,
	"swap_used_max" double precision,
	"swap_total_sum" double precision,
	"swap_total_min" double precision,
	"swap_total_max" double precision,
	"swap_samples" double precision NOT NULL
);
--> statement-breakpoint
ALTER TABLE "analytics_machine_gauges_raw" ADD COLUMN "cpu_sum" double precision;--> statement-breakpoint
ALTER TABLE "analytics_machine_gauges_raw" ADD COLUMN "cpu_min" double precision;--> statement-breakpoint
ALTER TABLE "analytics_machine_gauges_raw" ADD COLUMN "cpu_max" double precision;--> statement-breakpoint
ALTER TABLE "analytics_machine_gauges_raw" ADD COLUMN "memory_sum" double precision;--> statement-breakpoint
ALTER TABLE "analytics_machine_gauges_raw" ADD COLUMN "memory_min" double precision;--> statement-breakpoint
ALTER TABLE "analytics_machine_gauges_raw" ADD COLUMN "memory_max" double precision;--> statement-breakpoint
ALTER TABLE "analytics_machine_gauges_raw" ADD COLUMN "memory_used_sum" double precision;--> statement-breakpoint
ALTER TABLE "analytics_machine_gauges_raw" ADD COLUMN "memory_used_min" double precision;--> statement-breakpoint
ALTER TABLE "analytics_machine_gauges_raw" ADD COLUMN "memory_used_max" double precision;--> statement-breakpoint
ALTER TABLE "analytics_machine_gauges_raw" ADD COLUMN "memory_total_sum" double precision;--> statement-breakpoint
ALTER TABLE "analytics_machine_gauges_raw" ADD COLUMN "memory_total_min" double precision;--> statement-breakpoint
ALTER TABLE "analytics_machine_gauges_raw" ADD COLUMN "memory_total_max" double precision;--> statement-breakpoint
ALTER TABLE "analytics_machine_gauges_raw" ADD COLUMN "disk_sum" double precision;--> statement-breakpoint
ALTER TABLE "analytics_machine_gauges_raw" ADD COLUMN "disk_min" double precision;--> statement-breakpoint
ALTER TABLE "analytics_machine_gauges_raw" ADD COLUMN "disk_max" double precision;--> statement-breakpoint
ALTER TABLE "analytics_machine_gauges_raw" ADD COLUMN "disk_used_sum" double precision;--> statement-breakpoint
ALTER TABLE "analytics_machine_gauges_raw" ADD COLUMN "disk_used_min" double precision;--> statement-breakpoint
ALTER TABLE "analytics_machine_gauges_raw" ADD COLUMN "disk_used_max" double precision;--> statement-breakpoint
ALTER TABLE "analytics_machine_gauges_raw" ADD COLUMN "disk_total_sum" double precision;--> statement-breakpoint
ALTER TABLE "analytics_machine_gauges_raw" ADD COLUMN "disk_total_min" double precision;--> statement-breakpoint
ALTER TABLE "analytics_machine_gauges_raw" ADD COLUMN "disk_total_max" double precision;--> statement-breakpoint
ALTER TABLE "analytics_machine_gauges_raw" ADD COLUMN "load1_sum" double precision;--> statement-breakpoint
ALTER TABLE "analytics_machine_gauges_raw" ADD COLUMN "load1_min" double precision;--> statement-breakpoint
ALTER TABLE "analytics_machine_gauges_raw" ADD COLUMN "load1_max" double precision;--> statement-breakpoint
ALTER TABLE "analytics_machine_gauges_raw" ADD COLUMN "load5_sum" double precision;--> statement-breakpoint
ALTER TABLE "analytics_machine_gauges_raw" ADD COLUMN "load5_min" double precision;--> statement-breakpoint
ALTER TABLE "analytics_machine_gauges_raw" ADD COLUMN "load5_max" double precision;--> statement-breakpoint
ALTER TABLE "analytics_machine_gauges_raw" ADD COLUMN "load15_sum" double precision;--> statement-breakpoint
ALTER TABLE "analytics_machine_gauges_raw" ADD COLUMN "load15_min" double precision;--> statement-breakpoint
ALTER TABLE "analytics_machine_gauges_raw" ADD COLUMN "load15_max" double precision;--> statement-breakpoint
ALTER TABLE "analytics_machine_gauges_raw" ADD COLUMN "swap_used_sum" double precision;--> statement-breakpoint
ALTER TABLE "analytics_machine_gauges_raw" ADD COLUMN "swap_used_min" double precision;--> statement-breakpoint
ALTER TABLE "analytics_machine_gauges_raw" ADD COLUMN "swap_used_max" double precision;--> statement-breakpoint
ALTER TABLE "analytics_machine_gauges_raw" ADD COLUMN "swap_total_sum" double precision;--> statement-breakpoint
ALTER TABLE "analytics_machine_gauges_raw" ADD COLUMN "swap_total_min" double precision;--> statement-breakpoint
ALTER TABLE "analytics_machine_gauges_raw" ADD COLUMN "swap_total_max" double precision;--> statement-breakpoint
ALTER TABLE "analytics_machine_gauges_rolled" ADD COLUMN "cpu_sum" double precision;--> statement-breakpoint
ALTER TABLE "analytics_machine_gauges_rolled" ADD COLUMN "cpu_min" double precision;--> statement-breakpoint
ALTER TABLE "analytics_machine_gauges_rolled" ADD COLUMN "cpu_max" double precision;--> statement-breakpoint
ALTER TABLE "analytics_machine_gauges_rolled" ADD COLUMN "memory_sum" double precision;--> statement-breakpoint
ALTER TABLE "analytics_machine_gauges_rolled" ADD COLUMN "memory_min" double precision;--> statement-breakpoint
ALTER TABLE "analytics_machine_gauges_rolled" ADD COLUMN "memory_max" double precision;--> statement-breakpoint
ALTER TABLE "analytics_machine_gauges_rolled" ADD COLUMN "memory_used_sum" double precision;--> statement-breakpoint
ALTER TABLE "analytics_machine_gauges_rolled" ADD COLUMN "memory_used_min" double precision;--> statement-breakpoint
ALTER TABLE "analytics_machine_gauges_rolled" ADD COLUMN "memory_used_max" double precision;--> statement-breakpoint
ALTER TABLE "analytics_machine_gauges_rolled" ADD COLUMN "memory_total_sum" double precision;--> statement-breakpoint
ALTER TABLE "analytics_machine_gauges_rolled" ADD COLUMN "memory_total_min" double precision;--> statement-breakpoint
ALTER TABLE "analytics_machine_gauges_rolled" ADD COLUMN "memory_total_max" double precision;--> statement-breakpoint
ALTER TABLE "analytics_machine_gauges_rolled" ADD COLUMN "disk_sum" double precision;--> statement-breakpoint
ALTER TABLE "analytics_machine_gauges_rolled" ADD COLUMN "disk_min" double precision;--> statement-breakpoint
ALTER TABLE "analytics_machine_gauges_rolled" ADD COLUMN "disk_max" double precision;--> statement-breakpoint
ALTER TABLE "analytics_machine_gauges_rolled" ADD COLUMN "disk_used_sum" double precision;--> statement-breakpoint
ALTER TABLE "analytics_machine_gauges_rolled" ADD COLUMN "disk_used_min" double precision;--> statement-breakpoint
ALTER TABLE "analytics_machine_gauges_rolled" ADD COLUMN "disk_used_max" double precision;--> statement-breakpoint
ALTER TABLE "analytics_machine_gauges_rolled" ADD COLUMN "disk_total_sum" double precision;--> statement-breakpoint
ALTER TABLE "analytics_machine_gauges_rolled" ADD COLUMN "disk_total_min" double precision;--> statement-breakpoint
ALTER TABLE "analytics_machine_gauges_rolled" ADD COLUMN "disk_total_max" double precision;--> statement-breakpoint
ALTER TABLE "analytics_machine_gauges_rolled" ADD COLUMN "load1_sum" double precision;--> statement-breakpoint
ALTER TABLE "analytics_machine_gauges_rolled" ADD COLUMN "load1_min" double precision;--> statement-breakpoint
ALTER TABLE "analytics_machine_gauges_rolled" ADD COLUMN "load1_max" double precision;--> statement-breakpoint
ALTER TABLE "analytics_machine_gauges_rolled" ADD COLUMN "load5_sum" double precision;--> statement-breakpoint
ALTER TABLE "analytics_machine_gauges_rolled" ADD COLUMN "load5_min" double precision;--> statement-breakpoint
ALTER TABLE "analytics_machine_gauges_rolled" ADD COLUMN "load5_max" double precision;--> statement-breakpoint
ALTER TABLE "analytics_machine_gauges_rolled" ADD COLUMN "load15_sum" double precision;--> statement-breakpoint
ALTER TABLE "analytics_machine_gauges_rolled" ADD COLUMN "load15_min" double precision;--> statement-breakpoint
ALTER TABLE "analytics_machine_gauges_rolled" ADD COLUMN "load15_max" double precision;--> statement-breakpoint
ALTER TABLE "analytics_machine_gauges_rolled" ADD COLUMN "swap_used_sum" double precision;--> statement-breakpoint
ALTER TABLE "analytics_machine_gauges_rolled" ADD COLUMN "swap_used_min" double precision;--> statement-breakpoint
ALTER TABLE "analytics_machine_gauges_rolled" ADD COLUMN "swap_used_max" double precision;--> statement-breakpoint
ALTER TABLE "analytics_machine_gauges_rolled" ADD COLUMN "swap_total_sum" double precision;--> statement-breakpoint
ALTER TABLE "analytics_machine_gauges_rolled" ADD COLUMN "swap_total_min" double precision;--> statement-breakpoint
ALTER TABLE "analytics_machine_gauges_rolled" ADD COLUMN "swap_total_max" double precision;--> statement-breakpoint
ALTER TABLE "analytics_machine_gauges_raw" DROP COLUMN "cpu";--> statement-breakpoint
ALTER TABLE "analytics_machine_gauges_raw" DROP COLUMN "memory";--> statement-breakpoint
ALTER TABLE "analytics_machine_gauges_raw" DROP COLUMN "memory_used";--> statement-breakpoint
ALTER TABLE "analytics_machine_gauges_raw" DROP COLUMN "memory_total";--> statement-breakpoint
ALTER TABLE "analytics_machine_gauges_raw" DROP COLUMN "disk";--> statement-breakpoint
ALTER TABLE "analytics_machine_gauges_raw" DROP COLUMN "disk_used";--> statement-breakpoint
ALTER TABLE "analytics_machine_gauges_raw" DROP COLUMN "disk_total";--> statement-breakpoint
ALTER TABLE "analytics_machine_gauges_raw" DROP COLUMN "load1";--> statement-breakpoint
ALTER TABLE "analytics_machine_gauges_raw" DROP COLUMN "load5";--> statement-breakpoint
ALTER TABLE "analytics_machine_gauges_raw" DROP COLUMN "load15";--> statement-breakpoint
ALTER TABLE "analytics_machine_gauges_raw" DROP COLUMN "swap_used";--> statement-breakpoint
ALTER TABLE "analytics_machine_gauges_raw" DROP COLUMN "swap_total";--> statement-breakpoint
ALTER TABLE "analytics_machine_gauges_rolled" DROP COLUMN "cpu";--> statement-breakpoint
ALTER TABLE "analytics_machine_gauges_rolled" DROP COLUMN "memory";--> statement-breakpoint
ALTER TABLE "analytics_machine_gauges_rolled" DROP COLUMN "memory_used";--> statement-breakpoint
ALTER TABLE "analytics_machine_gauges_rolled" DROP COLUMN "memory_total";--> statement-breakpoint
ALTER TABLE "analytics_machine_gauges_rolled" DROP COLUMN "disk";--> statement-breakpoint
ALTER TABLE "analytics_machine_gauges_rolled" DROP COLUMN "disk_used";--> statement-breakpoint
ALTER TABLE "analytics_machine_gauges_rolled" DROP COLUMN "disk_total";--> statement-breakpoint
ALTER TABLE "analytics_machine_gauges_rolled" DROP COLUMN "load1";--> statement-breakpoint
ALTER TABLE "analytics_machine_gauges_rolled" DROP COLUMN "load5";--> statement-breakpoint
ALTER TABLE "analytics_machine_gauges_rolled" DROP COLUMN "load15";--> statement-breakpoint
ALTER TABLE "analytics_machine_gauges_rolled" DROP COLUMN "swap_used";--> statement-breakpoint
ALTER TABLE "analytics_machine_gauges_rolled" DROP COLUMN "swap_total";--> statement-breakpoint
CREATE UNIQUE INDEX "analytics_machine_gauges_1h_time_bucket_machine_id_idx" ON "analytics_machine_gauges_1h" ("time_bucket","machine_id");--> statement-breakpoint
ALTER TABLE "analytics_machine_gauges_1h" ADD CONSTRAINT "analytics_machine_gauges_1h_machine_id_machines_id_fkey" FOREIGN KEY ("machine_id") REFERENCES "machines"("id") ON DELETE CASCADE;