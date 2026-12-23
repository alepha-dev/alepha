CREATE TABLE "analytics_tabs" (
	"id" uuid PRIMARY KEY,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"name" text NOT NULL,
	"dataset" text NOT NULL,
	"metric" text NOT NULL,
	"dimension" text NOT NULL,
	"filters" jsonb DEFAULT '{}' NOT NULL,
	"created_by" text
);
