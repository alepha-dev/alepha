import { $inject } from "alepha";
import { $job } from "alepha/api/jobs";
import { $logger } from "alepha/logger";

import { JobPullRequestLander } from "../services/JobPullRequestLander.ts";

export class JobPullRequestJobs {
  protected readonly log = $logger();
  protected readonly lander = $inject(JobPullRequestLander);

  /**
   * Lands the job pull requests no delivery woke (#Q4690): a job that just
   * ended, a mergeable state GitHub settled after the last delivery, a
   * follow-up job's rebase that went green.
   *
   * ⚠️ `*\/5 * * * *`, the expression Ship's deploy jobs already use, so it
   * adds no Cloudflare cron trigger (#F1325).
   */
  public readonly land = $job({
    name: "pull-requests.land-job-prs",
    description:
      "Rebase-merges the green pull requests agent jobs left open, and starts a rebase for the ones that conflict, every five minutes.",
    cron: "*/5 * * * *",
    timeout: [4, "minutes"],
    handler: async () => {
      const counts = await this.lander.sweep();
      if (counts.merged + counts.rebasing > 0) {
        this.log.info("Job pull requests landed", counts);
      }
    },
  });
}
