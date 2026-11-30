import { $inject } from "alepha";
import { $job } from "alepha/api/jobs";

import { AppRedeployService } from "../services/AppRedeployService.ts";

/**
 * Runs the redeploys copies are owed (#Q4603), each a minute after the last
 * change to its environment.
 */
export class AppRedeployJobs {
  protected readonly redeploys = $inject(AppRedeployService);

  public readonly tick = $job({
    name: "apps.redeploy",
    description:
      "Redeploys the copies whose personas, persona mode or protection changed a minute ago.",
    cron: "* * * * *",
    lock: true,
    timeout: [2, "minutes"],
    handler: async () => {
      await this.redeploys.runDue();
    },
  });
}
