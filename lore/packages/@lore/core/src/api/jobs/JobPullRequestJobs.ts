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
   * delivery announces. It arms no wait: the daily {@link rearm} does.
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

  /**
   * The hourly reconcile (#Q5200): Lore's open and draft pull request rows
   * set against GitHub's list, so a row a lost or misordered delivery left
   * wrong (a ready pull request read as a draft) is fixed within the hour,
   * and the lander sees it.
   *
   * ⚠️ `0 * * * *`, the expression the hourly project checks already use,
   * so it adds no Cloudflare cron trigger (#F1325).
   */
  public readonly reconcile = $job({
    name: "pull-requests.reconcile",
    description:
      "Every hour, sets the open and draft pull request rows against GitHub's list of open pull requests, and fixes the ones that disagree.",
    cron: "0 * * * *",
    timeout: [4, "minutes"],
    handler: async () => {
      await this.lander.reconcile();
    },
  });

  /**
   * The daily re-arm (#Q5176): a project with a ready job pull request, no
   * wait armed and no batch open gets its wait, so a lost readiness edge
   * never strands a pull request. The count is logged, so a lost edge
   * shows instead of passing silently.
   *
   * ⚠️ `0 3 * * *`, the daily expression other jobs already use, so it
   * adds no Cloudflare cron trigger (#F1325).
   */
  public readonly rearm = $job({
    name: "pull-requests.rearm-landing",
    description:
      "Once a day, arms the landing wait of every project with a ready job pull request and no wait or batch, in case its readiness edge was lost.",
    cron: "0 3 * * *",
    timeout: [4, "minutes"],
    handler: async () => {
      const armed = await this.lander.rearm();
      if (armed.length > 0) {
        this.log.info("Landing waits re-armed", {
          projects: armed.length,
          projectIds: armed,
        });
      }
    },
  });
}
