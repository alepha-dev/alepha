-- An agent account's quota as its jobs last reported it (#Q5010, epic #E206):
-- one nullable column, additive.
ALTER TABLE "accounts" ADD COLUMN "quota" jsonb;
