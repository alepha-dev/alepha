-- An agent account out of credit (#Q5162): one nullable column, additive.
ALTER TABLE "accounts" ADD COLUMN "exhaustion" jsonb;
