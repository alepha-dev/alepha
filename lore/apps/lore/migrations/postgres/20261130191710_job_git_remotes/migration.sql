-- Any git repository (#Q4644, epic #E187): whether a host's Bay clones any
-- git remote with its jobs user's own credentials, from its inventory.
ALTER TABLE "hosts" ADD COLUMN "jobs_git_remotes" boolean;