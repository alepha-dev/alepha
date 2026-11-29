CREATE TYPE "app_instances_persona_mode_enum" AS ENUM('off', 'agents', 'public');--> statement-breakpoint
CREATE TYPE "deployments_persona_mode_enum" AS ENUM('off', 'agents', 'public');--> statement-breakpoint
ALTER TABLE "app_instances" ADD COLUMN "persona_mode" "app_instances_persona_mode_enum";--> statement-breakpoint
ALTER TABLE "app_instances" ADD COLUMN "persona_mode_confirmed" boolean;--> statement-breakpoint
ALTER TABLE "deployments" ADD COLUMN "persona_mode" "deployments_persona_mode_enum";