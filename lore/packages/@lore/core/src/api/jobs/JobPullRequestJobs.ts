import { $inject } from "alepha";
import { $job } from "alepha/api/jobs";
import { $logger } from "alepha/logger";

import { JobPullRequestLander } from "../services/JobPullRequestLander.ts";

export class JobPullRequestJobs {
  protected readonly log = $logger();
  protected readonly lander = $inject(JobPullRequestLander);

  /**
   * The lander's safety net (#Q5101): a wait whose delayed job was lost,
   * and each open batch's landing pull request, whose mergeable state no
   * delivery announces. It arms no wait.
   *
   * ⚠️ `*\/5 * * * *`, the expression Ship's deploy jobs already use, so it
   * adds no Cloudflare cron trigger (#F1325).
   */
  public readonly land = $job({
    name: "pull-requests.land-job-prs",
    description:
      "Lands the job pull requests whose wait ran out, and merges or runs again each open batch's landing pull request, every five minutes.",
    cron: "*/5 * * * *",
    timeout: [4, "minutes"],
    handler: async () => {
      const counts = await this.lander.sweep();
      if (counts.merged + counts["auto-merge"] + counts.landing > 0) {
        this.log.info("Job pull requests landed", counts);
      }
    },
  });
}
