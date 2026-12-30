import { $inject } from "alepha";
import { $job } from "alepha/api/jobs";

import { CiOrchestratorService } from "../services/CiOrchestratorService.ts";

/**
 * Starts the pipelines whose `schedule` trigger is due (#Q6613), each minute.
 */
export class CiScheduleJobs {
  protected readonly orchestrator = $inject(CiOrchestratorService);

  public readonly tick = $job({
    name: "ci.schedule",
    description: "Starts the Lore CI pipelines whose schedule is due.",
    cron: "* * * * *",
    handler: async ({ now }) => {
      await this.orchestrator.runDue(now.toISOString());
    },
  });
}
