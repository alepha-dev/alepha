CREATE TYPE "ota_bundles_platform_enum" AS ENUM('ios', 'android');--> statement-breakpoint
CREATE TYPE "ota_bundles_status_enum" AS ENUM('uploading', 'ready', 'failed', 'deleted');--> statement-breakpoint
CREATE TYPE "ota_devices_platform_enum" AS ENUM('ios', 'android');--> statement-breakpoint
CREATE TABLE "ota_apps" (
	"id" uuid PRIMARY KEY,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"app_id" text NOT NULL,
	"name" text NOT NULL,
	"public_key" text NOT NULL,
	"key_id" text NOT NULL,
	"default_channel" text DEFAULT 'production' NOT NULL,
	"publisher_key_ids" text[] DEFAULT '{}'::text[] NOT NULL
);
--> statement-breakpoint
CREATE TABLE "ota_bundles" (
	"id" uuid PRIMARY KEY,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"app_ref" uuid NOT NULL,
	"platform" "ota_bundles_platform_enum" NOT NULL,
	"variant" text NOT NULL,
	"version" text NOT NULL,
	"channel" text NOT NULL,
	"builds" text[] NOT NULL,
	"fingerprint" text NOT NULL,
	"key_id" text NOT NULL,
	"archive_sha256" text NOT NULL,
	"expanded_size" integer NOT NULL,
	"files" integer NOT NULL,
	"checksum" text NOT NULL,
	"session_key" text NOT NULL,
	"ciphertext_sha256" text NOT NULL,
	"size" integer NOT NULL,
	"status" "ota_bundles_status_enum" NOT NULL,
	"file_id" uuid,
	"killed_at" timestamp with time zone,
	"killed_reason" text,
	"last_link_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "ota_channels" (
	"id" uuid PRIMARY KEY,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"app_ref" uuid NOT NULL,
	"name" text NOT NULL,
	"allow_self_assign" boolean DEFAULT false NOT NULL,
	"cohorts" jsonb DEFAULT '{}' NOT NULL
);
--> statement-breakpoint
CREATE TABLE "ota_device_overrides" (
	"id" uuid PRIMARY KEY,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"app_ref" uuid NOT NULL,
	"device_id" text NOT NULL,
	"channel" text,
	"bundle_id" uuid,
	"note" text
);
--> statement-breakpoint
CREATE TABLE "ota_devices" (
	"id" uuid PRIMARY KEY,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"app_ref" uuid NOT NULL,
	"device_id" text NOT NULL,
	"platform" "ota_devices_platform_enum" NOT NULL,
	"version_code" text NOT NULL,
	"version_build" text,
	"version_name" text NOT NULL,
	"channel" text,
	"plugin_version" text,
	"is_emulator" boolean,
	"failed_versions" text[] DEFAULT '{}'::text[] NOT NULL,
	"last_seen_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "ota_apps_app_id_idx" ON "ota_apps" ("app_id");--> statement-breakpoint
CREATE UNIQUE INDEX "ota_bundles_app_ref_platform_version_idx" ON "ota_bundles" ("app_ref","platform","version");--> statement-breakpoint
CREATE UNIQUE INDEX "ota_channels_app_ref_name_idx" ON "ota_channels" ("app_ref","name");--> statement-breakpoint
CREATE UNIQUE INDEX "ota_device_overrides_app_ref_device_id_idx" ON "ota_device_overrides" ("app_ref","device_id");--> statement-breakpoint
CREATE UNIQUE INDEX "ota_devices_app_ref_device_id_idx" ON "ota_devices" ("app_ref","device_id");--> statement-breakpoint
ALTER TABLE "ota_bundles" ADD CONSTRAINT "ota_bundles_app_ref_ota_apps_id_fkey" FOREIGN KEY ("app_ref") REFERENCES "ota_apps"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "ota_channels" ADD CONSTRAINT "ota_channels_app_ref_ota_apps_id_fkey" FOREIGN KEY ("app_ref") REFERENCES "ota_apps"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "ota_device_overrides" ADD CONSTRAINT "ota_device_overrides_app_ref_ota_apps_id_fkey" FOREIGN KEY ("app_ref") REFERENCES "ota_apps"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "ota_devices" ADD CONSTRAINT "ota_devices_app_ref_ota_apps_id_fkey" FOREIGN KEY ("app_ref") REFERENCES "ota_apps"("id") ON DELETE CASCADE;