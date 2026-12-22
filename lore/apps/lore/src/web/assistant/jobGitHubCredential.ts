import {
  type HostJobResource,
  isGitHubRepository,
  jobRepositoryOf,
} from "@lore/core/schemas";

/**
 * The GitHub credential to name on a job's session (#Q6032). Another forge's
 * token is recorded as `app` too, and its label names GitHub's App: only a
 * repository on GitHub has one to name.
 */
export const jobGitHubCredential = (
  job: { input: Pick<HostJobResource["input"], "credential"> } | undefined,
  repositoryUrl: string | undefined,
): HostJobResource["input"]["credential"] =>
  isGitHubRepository(jobRepositoryOf(repositoryUrl) ?? "")
    ? job?.input.credential
    : undefined;
