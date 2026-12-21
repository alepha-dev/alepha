import { BotSignatures, HostJobs, JobKeyService } from "@lore/core/api";
import type { BotSignature } from "@lore/core/schemas";
import { $inject, Alepha } from "alepha";
import type { UserAccountToken } from "alepha/security";

/**
 * The agent job a quest write comes from (#Q4350): the job whose key made
 * the current request, read from the key itself, so no prompt change and no
 * tool parameter is needed. A member's own request answers nothing.
 */
export class QuestJobStamp {
  protected readonly alepha = $inject(Alepha);
  protected readonly signatures = $inject(BotSignatures);

  /**
   * The id of the agent job whose key made the current request, if one did.
   */
  public async callerJob(): Promise<string | undefined> {
    const request = this.alepha.store.get("alepha.http.request") as
      | { user?: UserAccountToken }
      | undefined;
    if (!request?.user) return undefined;
    // Resolved where it is used: the key service reaches the MCP scope,
    // which a quest write outside MCP never loads.
    const key = await this.alepha
      .inject(JobKeyService)
      .scopeOf(request.user)
      .catch(() => undefined);
    return key?.jobId;
  }

  /**
   * The caller's job, the agent CLI it runs (#Q4353), the bot it runs as
   * (#E251) and the branch it works on (#Q5815), what a quest's stamp carries: all undefined for a member's
   * own request, `agent` undefined when the job named none, `branch` when it
   * has no source branch.
   */
  public async callerAgent(): Promise<{
    jobId?: string;
    agent?: string;
    bot?: BotSignature;
    branch?: string;
  }> {
    const jobId = await this.callerJob();
    if (!jobId) return {};
    const job = await this.alepha
      .inject(HostJobs)
      .get(jobId)
      .catch(() => undefined);
    return {
      jobId,
      agent: job?.input.agent,
      bot: await this.signatures.current(),
      branch: job?.input.source?.branch,
    };
  }
}
