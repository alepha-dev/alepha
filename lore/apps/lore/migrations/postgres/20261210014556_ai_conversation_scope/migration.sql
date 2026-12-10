-- The assistant's conversations record their persona and scope (#Q4884):
-- two nullable columns and an index, nothing rebuilt or dropped.
ALTER TABLE "ai_conversations" ADD COLUMN "persona" text;--> statement-breakpoint
ALTER TABLE "ai_conversations" ADD COLUMN "scope" text;--> statement-breakpoint
CREATE INDEX "ai_conversations_user_id_scope_updated_at_idx" ON "ai_conversations" ("user_id","scope","updated_at");