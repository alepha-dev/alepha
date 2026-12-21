ALTER TABLE "project_dashboard_cards" ADD COLUMN "content_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "project_dashboard_cards" ADD COLUMN "pinned_message_id" uuid;--> statement-breakpoint
ALTER TABLE "project_dashboard_cards" ADD COLUMN "pinned_card_index" integer;