ALTER TABLE "personas" ADD COLUMN "realm" text;--> statement-breakpoint
ALTER TABLE "personas" ADD COLUMN "avatar_file_id" uuid;--> statement-breakpoint
ALTER TABLE "personas" ADD COLUMN "avatar_hash" text;--> statement-breakpoint
ALTER TABLE "personas" ADD COLUMN "attributes" jsonb;