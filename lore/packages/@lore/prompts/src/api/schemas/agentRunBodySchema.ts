import { agentRunSchema, agentRunSourceSchema } from "@lore/core/schemas";
import { type Infer, z } from "alepha";

/**
 * A free-text run (#Q4674): the words an agent runs on the project's Agent
 * host, with no saved prompt behind them, and where and how it runs. What
 * `lore agent run` and `agent_run` send.
 */
export const agentRunBodySchema = z.object({
  /**
   * The words the agent runs, as given. The job records them with the
   * preamble that says where the code is.
   */
  text: z.string().trim().min(1).max(131_072),
  host: agentRunSchema.shape.host,
  agentAccount: agentRunSchema.shape.agentAccount,
  agent: agentRunSchema.shape.agent,
  model: agentRunSchema.shape.model,
  /**
   * The code the agent reads, at a branch, a tag, a commit or
   * `pull/<n>/head`; absent, the default branch. Read only: a free-text run
   * never writes to the repository.
   */
  ref: agentRunSourceSchema.shape.ref,
  /**
   * The job's time in seconds; absent, every agent job's default.
   */
  timeout: z.integer().min(60).optional(),
  /**
   * Its idle window in seconds (#Q4718): how long the agent may write
   * nothing before Bay pokes it, then kills it; absent, the run it
   * continues', else Bay's default.
   */
  idle: z.integer().min(60).max(43_200).optional(),
  /**
   * A free-text run that ended unfinished, continued on its host, in its
   * workspace, resuming its agent session: `text` is what it is told next.
   */
  continue: z.uuid().optional(),
});

export type AgentRunBody = Infer<typeof agentRunBodySchema>;
