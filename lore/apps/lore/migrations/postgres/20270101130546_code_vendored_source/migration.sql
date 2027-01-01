ALTER TABLE "code_dependencies" ADD COLUMN "vendored" jsonb;--> statement-breakpoint
ALTER TABLE "code_dependencies" ADD COLUMN "vendored_behind" integer DEFAULT 0 NOT NULL;