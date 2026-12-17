import { $inject } from "alepha";
import { $job } from "alepha/api/jobs";

import { GitLabDeliveryService } from "../services/GitLabDeliveryService.ts";

/**
 * The sweep of GitLab's deliveries (#Q4971): what a deferred handling left,
 * every five minutes, and the rows past three days.
 */
export class GitLabDeliveryJobs {
  protected readonly deliveries = $inject(GitLabDeliveryService);

  public readonly sweepGitLabDeliveries = $job({
    name: "code.gitlab-deliveries-sweep",
    description:
      "Handles the GitLab webhook deliveries a deferred run left pending or failed, and prunes those past three days.",
    cron: "*/5 * * * *",
    timeout: [2, "minutes"],
    rules: {
      "db.repeated-query": {
        limit: GitLabDeliveryService.SWEEP_BATCH_SIZE,
        reason:
          "Sweeps up to 50 queued deliveries individually: each row has its own guarded claim and finish updates and runs its webhook handlers.",
      },
    },
    handler: async () => {
      await this.deliveries.sweep();
    },
  });
}
