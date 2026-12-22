ALTER TABLE "epic_review_items" ADD COLUMN "answered_by_bot" jsonb;--> statement-breakpoint
ALTER TABLE "epic_review_items" ADD COLUMN "created_by_bot" jsonb;--> statement-breakpoint
ALTER TABLE "epic_reviews" ADD COLUMN "created_by_bot" jsonb;--> statement-breakpoint
ALTER TABLE "folio_revisions" ADD COLUMN "bot" jsonb;--> statement-breakpoint
ALTER TABLE "folio_rows" ADD COLUMN "updated_by_bot" jsonb;