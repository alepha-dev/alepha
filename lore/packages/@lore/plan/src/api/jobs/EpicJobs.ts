import { $inject } from "alepha";
import { $job } from "alepha/api/jobs";
import { DateTimeProvider } from "alepha/datetime";
import { $logger } from "alepha/logger";

import { EpicWorkflowService } from "../services/EpicWorkflowService.ts";
import { QuestFlowService } from "../services/QuestFlowService.ts";

export class EpicJobs {
  protected readonly log = $logger();
  protected readonly workflow = $inject(EpicWorkflowService);
  protected readonly flow = $inject(QuestFlowService);
  protected readonly dt = $inject(DateTimeProvider);

  /**
   * Safety net for epic transitions a failed follow-up write left undone
   * (#Q2547).
   *
   * An epic moves after a quest's own write has landed: the first accept
   * starts it, the last completion or shelve completes it. If that follow-up
   * write fails after the quest action succeeded, the sweep heals it on the
   * hourly pass. See `EpicWorkflowService.sweep` for what is healed.
   */
  public readonly sweep = $job({
    name: "epics.sweep-transitions",
    description:
      "Completes in-progress epics with no open quest, starts ready epics that already hold an accepted quest, and puts each epic's quests back in step with its draft status, hourly.",
    cron: "0 * * * *",
    timeout: [2, "minutes"],
    handler: async () => {
      const { started, completed, drafted, readied } =
        await this.workflow.sweep();
      if (started + completed + drafted + readied > 0) {
        this.log.info("Epic transitions healed", {
          started,
          completed,
          drafted,
          readied,
        });
      }
    },
  });

  /**
   * The day that just ended, into `quest_flow_daily` (#Q2998), nightly at
   * midnight.
   */
  public readonly snapshotFlow = $job({
    name: "quests.snapshot-flow",
    description:
      "Records how many quests sat in each state at the end of the day, per project, epic, release and area, nightly.",
    cron: "0 0 * * *",
    timeout: [5, "minutes"],
    rules: {
      "db.repeated-query": {
        limit: 100,
        reason:
          "Instance-wide nightly snapshot keyset-pages all quests in 1,000-row batches and writes chunked quest_flow_daily rows across enabled projects",
      },
    },
    handler: async () => {
      const day = this.dt.now().subtract(1, "day").toISOString().slice(0, 10);
      const rows = await this.flow.snapshotAll(day);
      this.log.info("Quest flow snapshot written", { day, rows });
    },
  });
}
