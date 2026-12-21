import { $inject } from "alepha";
import { $job } from "alepha/api/jobs";

import { AppFollowService } from "../services/AppFollowService.ts";
import { AppRedeployService } from "../services/AppRedeployService.ts";

/**
 * Runs the redeploys copies are owed (#Q4603), each a minute after the last
 * change to its environment, then the deploys owed to the copies following a
 * tag a build was pushed under (#Q5853).
 */
export class AppRedeployJobs {
  protected readonly redeploys = $inject(AppRedeployService);
  protected readonly follows = $inject(AppFollowService);

  public readonly tick = $job({
    name: "apps.redeploy",
    description:
      "Redeploys the copies whose personas, persona mode or protection changed a minute ago, and deploys the tag a following copy is owed.",
    cron: "* * * * *",
    lock: true,
    timeout: [2, "minutes"],
    handler: async () => {
      await this.redeploys.runDue();
      await this.follows.runDue();
    },
  });
}
