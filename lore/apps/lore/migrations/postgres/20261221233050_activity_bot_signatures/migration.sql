ALTER TABLE "audits" ADD COLUMN "delegate" text;--> statement-breakpoint
ALTER TABLE "project_events" ADD COLUMN "bot" jsonb;--> statement-breakpoint
CREATE INDEX "audits_scope_type_scope_id_delegate_created_at_idx" ON "audits" ("scope_type","scope_id","delegate","created_at") WHERE scope_id IS NOT NULL AND delegate IS NOT NULL;