import { $inject } from "alepha";
import { $job } from "alepha/api/jobs";

import { GitHubCodeAccountBackfill } from "../services/GitHubCodeAccountBackfill.ts";

/**
 * The nightly run of `GitHubCodeAccountBackfill` (#Q4970): a connect runs it
 * once per process already, so this one finishes a run a failure cut short,
 * or one no connect has started since a deploy. Writes nothing when every
 * connected GitHub repository names its account.
 */
export class GitHubCodeAccountBackfillJobs {
  protected readonly backfill = $inject(GitHubCodeAccountBackfill);

  public readonly backfillGitHubAccounts = $job({
    name: "accounts.backfill-github",
    description:
      "Gives every connected GitHub repository its github code account: one per App installation, homed where it was first connected, lent to the other projects connected through it; writes nothing once every row names one.",
    cron: "40 3 * * *",
    timeout: [2, "minutes"],
    retry: { retries: 2 },
    handler: async () => {
      await this.backfill.run();
    },
  });
}
