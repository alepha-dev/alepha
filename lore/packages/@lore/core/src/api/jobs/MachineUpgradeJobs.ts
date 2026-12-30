import { $inject } from "alepha";
import { $job } from "alepha/api/jobs";
import { $logger } from "alepha/logger";

import { MachineAutoUpgrade } from "../services/MachineAutoUpgrade.ts";

/**
 * The pass behind automatic Bay upgrades (#Q6580). A machine is looked at
 * when it reports in and when a job of its ends too: this one finds the
 * version that came out while nothing happened on it.
 */
export class MachineUpgradeJobs {
  protected readonly log = $logger();
  protected readonly upgrades = $inject(MachineAutoUpgrade);

  public readonly autoUpgrade = $job({
    name: "machines.auto-upgrade",
    description:
      "Upgrades each idle machine whose Bay upgrades itself to the newest version of its channel, and holds the queue of one behind for a day.",
    cron: "*/5 * * * *",
    timeout: [2, "minutes"],
    rules: {
      "db.repeated-query": {
        limit: 200,
        reason:
          "Each machine that is behind is a transaction of its own: a guarded claim of its row, then a look at its open commands and running jobs, so two replicas never queue two upgrades and one machine's failure is not the others'.",
      },
    },
    handler: async () => {
      const sent = await this.upgrades.sweep();
      if (sent > 0) this.log.info("Automatic Bay upgrades sent", { sent });
    },
  });
}
