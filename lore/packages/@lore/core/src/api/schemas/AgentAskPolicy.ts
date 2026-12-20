/**
 * Which agent jobs may ask a member through Lore's `ask` tool (#E245,
 * #Q5764, the epic's review question 3): a write job working a quest or an
 * epic. Review, landing and triage runs may not: they keep ending with the
 * quest tagged `needs-answer`. One rule, read by the preamble that tells
 * the job and by the tool that refuses it.
 */
export class AgentAskPolicy {
  /**
   * The prompts that land other jobs' work: write jobs that may not ask.
   * `land` ran as `land-pull-requests` until #Q5776.
   */
  public static readonly LANDING_PROMPTS = new Set([
    "land",
    "land-pull-requests",
  ]);

  public static mayAsk(job: {
    mode?: "none" | "read" | "write";
    questNumber?: number;
    epicNumber?: number;
    prompt?: string;
    subjectType?: string;
  }): boolean {
    if (job.mode !== "write") return false;
    if (job.questNumber === undefined && job.epicNumber === undefined) {
      return false;
    }
    if (job.subjectType === "landing_batch") return false;
    if (job.prompt && AgentAskPolicy.LANDING_PROMPTS.has(job.prompt)) {
      return false;
    }
    return true;
  }

  /**
   * Why a job may not ask, for the tool's refusal.
   */
  public static readonly REFUSAL =
    "Only a write job working a quest or an epic may ask a member. Review, landing and triage runs decide alone: put the open decision on its quest (a comment and the tag `needs-answer`) and end your run.";
}
