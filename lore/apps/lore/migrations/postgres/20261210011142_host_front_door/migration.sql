CREATE TYPE "hosts_front_door_enum" AS ENUM('none', 'cloudflare');--> statement-breakpoint
CREATE TYPE "hosts_public_listeners_enum" AS ENUM('open', 'closed');--> statement-breakpoint
CREATE TABLE "front_door_dns_records" (
	"id" uuid PRIMARY KEY,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"host_id" uuid NOT NULL,
	"hostname" text NOT NULL,
	"zone_id" text NOT NULL,
	"record_id" text NOT NULL,
	"previous" jsonb
);
--> statement-breakpoint
ALTER TABLE "hosts" ADD COLUMN "front_door" "hosts_front_door_enum" DEFAULT 'none'::"hosts_front_door_enum" NOT NULL;--> statement-breakpoint
ALTER TABLE "hosts" ADD COLUMN "front_door_host_id" uuid;--> statement-breakpoint
ALTER TABLE "hosts" ADD COLUMN "tunnel_id" text;--> statement-breakpoint
ALTER TABLE "hosts" ADD COLUMN "tunnel_token" text;--> statement-breakpoint
ALTER TABLE "hosts" ADD COLUMN "tunnel_token_key_version" integer;--> statement-breakpoint
ALTER TABLE "hosts" ADD COLUMN "tunnel_token_ack_at" text;--> statement-breakpoint
ALTER TABLE "hosts" ADD COLUMN "tunnel_stale_connectors" text[];--> statement-breakpoint
ALTER TABLE "hosts" ADD COLUMN "public_listeners" "hosts_public_listeners_enum" DEFAULT 'open'::"hosts_public_listeners_enum" NOT NULL;--> statement-breakpoint
ALTER TABLE "hosts" ADD COLUMN "front_door_domains" text[];--> statement-breakpoint
ALTER TABLE "hosts" ADD COLUMN "front_door_error" text;--> statement-breakpoint
CREATE UNIQUE INDEX "front_door_dns_records_host_id_hostname_idx" ON "front_door_dns_records" ("host_id","hostname");--> statement-breakpoint
ALTER TABLE "front_door_dns_records" ADD CONSTRAINT "front_door_dns_records_host_id_hosts_id_fkey" FOREIGN KEY ("host_id") REFERENCES "hosts"("id") ON DELETE CASCADE;