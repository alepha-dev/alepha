import { QuestTagRegistry } from "@lore/core/api";
import type { AgentAskInput, HostJob } from "@lore/core/schemas";
import { $inject } from "alepha";
import { BadRequestError } from "alepha/server";

import { JobSessionService } from "./JobSessionService.ts";

/**
 * A job's question to a member (#E245, #Q5764): held on its session's
 * answer while it waits, and its quest tagged `needs-answer` meanwhile, so
 * it shows under Asks; the tag goes once the question is answered or
 * skipped (`ChatPersonalRoomService.answerJobAsk`).
 */
export class ChatAskService {
  public static readonly TAG = "needs-answer";

  protected readonly sessions = $inject(JobSessionService);
  protected readonly questTags = $inject(QuestTagRegistry);

  public async hold(
    job: HostJob,
    questNumber: number | undefined,
    input: AgentAskInput,
  ): Promise<void> {
    // Tag first, and remember the quest only if this question tagged it:
    // its answer must not clear a `needs-answer` somebody else left.
    const tagged =
      questNumber !== undefined &&
      (await this.questTags.set(
        job.projectId,
        questNumber,
        ChatAskService.TAG,
        true,
      ));
    let held: unknown;
    try {
      held = await this.sessions.holdAsk(
        job.id,
        input,
        tagged ? questNumber : undefined,
      );
    } catch (error) {
      if (tagged) await this.settled(job.projectId, questNumber);
      throw error;
    }
    if (!held) {
      if (tagged) await this.settled(job.projectId, questNumber);
      throw new BadRequestError(
        "This job has no Job session to ask in: decide alone, or put the question on the quest",
      );
    }
  }

  /**
   * The question is answered or skipped: the tag it put on its quest goes.
   */
  public async settled(
    projectId: number,
    questNumber: number | undefined,
  ): Promise<void> {
    if (questNumber === undefined) return;
    await this.questTags.set(projectId, questNumber, ChatAskService.TAG, false);
  }

  /**
   * The message the job reads as the answer.
   */
  public static note(
    input: AgentAskInput,
    member: string,
    answers: string[] | undefined,
  ): string {
    if (!answers) {
      return `Skipped by ${member}: nobody answers your question, decide alone and say what you chose.`;
    }
    return input.questions
      .map(
        (question, index) =>
          `Answer to your question "${question.question}": ${answers[index] ?? ""} (by ${member})`,
      )
      .join("\n");
  }
}
