-- A project's default deploy host (#Q4698): where a copy created with no
-- host named goes when several hosts are lent. Additive, no foreign key.
ALTER TABLE "projects" ADD COLUMN "default_deploy_host_id" uuid;
