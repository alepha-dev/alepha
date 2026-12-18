CREATE TYPE "notification_devices_platform_enum" AS ENUM('ios', 'android', 'web');--> statement-breakpoint
CREATE TABLE "notification_devices" (
	"id" uuid PRIMARY KEY,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"user_id" uuid NOT NULL,
	"token" text NOT NULL,
	"platform" "notification_devices_platform_enum" NOT NULL,
	"device_id" text,
	"app_version" text,
	"last_seen_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "notification_devices_token_idx" ON "notification_devices" ("token");--> statement-breakpoint
CREATE INDEX "notification_devices_user_id_idx" ON "notification_devices" ("user_id");