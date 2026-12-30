CREATE TABLE "code_npm_packages" (
	"id" uuid PRIMARY KEY,
	"name" text NOT NULL,
	"status" text NOT NULL,
	"latest" text,
	"repository" text,
	"releases" jsonb NOT NULL,
	"etag" text,
	"checked_at" timestamp with time zone NOT NULL,
	"used_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "code_npm_packages_name_idx" ON "code_npm_packages" ("name");--> statement-breakpoint
CREATE INDEX "code_npm_packages_used_at_idx" ON "code_npm_packages" ("used_at");