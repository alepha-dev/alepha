-- A copy may deploy through an account instead of a host (#Q4959, epic
-- #E206): `account_id` is its target, `resource_account_id` the account its
-- resources were last named in (the twin of `resource_host_id`). Additive:
-- two nullable columns and an index, no rebuild.
ALTER TABLE "app_instances" ADD COLUMN "account_id" uuid;--> statement-breakpoint
ALTER TABLE "app_instances" ADD COLUMN "resource_account_id" uuid;--> statement-breakpoint
CREATE INDEX "app_instances_account_id_idx" ON "app_instances" ("account_id");--> statement-breakpoint
ALTER TABLE "app_instances" ADD CONSTRAINT "app_instances_account_id_accounts_id_fkey" FOREIGN KEY ("account_id") REFERENCES "accounts"("id") ON DELETE SET NULL;