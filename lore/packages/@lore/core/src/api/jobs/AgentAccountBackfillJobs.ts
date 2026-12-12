import { $inject } from "alepha";
import { $job } from "alepha/api/jobs";

import { AgentAccountBackfill } from "../services/AgentAccountBackfill.ts";

/**
 * The nightly run of `AgentAccountBackfill` (#Q4960): the first read of an
 * agent account runs it once per process already, so this one only
 * finishes a run a failure cut short. It writes nothing when every legacy
 * account is copied.
 */
export class AgentAccountBackfillJobs {
  protected readonly backfill = $inject(AgentAccountBackfill);

  public readonly backfillAgentAccounts = $job({
    name: "accounts.backfill-agents",
    description:
      "Copies the agent accounts of agent_accounts that are not in accounts yet, with their loans and defaults; writes nothing once every one is copied.",
    cron: "30 3 * * *",
    timeout: [2, "minutes"],
    retry: { retries: 2 },
    handler: async () => {
      await this.backfill.run();
    },
  });
}
