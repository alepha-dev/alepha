import { JobKeyService } from "@lore/core/api";
import {
  AgentAskPolicy,
  agentAskInputSchema,
  hostJobs,
} from "@lore/core/schemas";
import { $inject, z } from "alepha";
import { $tool } from "alepha/mcp";
import { $repository } from "alepha/orm";
import { BadRequestError, ForbiddenError } from "alepha/server";

import { ChatAskService } from "../../api/services/ChatAskService.ts";

/**
 * Lore's own `ask` tool (#E245, #Q5764): an agent job asks a member one to
 * four questions, in Claude Code's `AskUserQuestion` shape, and its run
 * ends waiting. The question is held on the job session's answer, drawn as
 * a card in Lore Agents; the member's answer arrives as the job's next
 * message (a live message, or a resumed run).
 *
 * A job key only, and only a write job working a quest or an epic
 * (`AgentAskPolicy`): review, landing and triage runs are refused with the
 * reason, so the preamble is not the only guard.
 */
export class ChatAskTools {
  protected readonly jobKeys = $inject(JobKeyService);
  protected readonly jobs = $repository(hostJobs);
  protected readonly asks = $inject(ChatAskService);

  ask = $tool({
    description:
      "Ask a member of the project a question you cannot decide alone, then END YOUR TURN: the answer arrives as your next message. 1 to 4 questions, each with 2 to 4 options (a short label and a description), optionally naming the option you recommend; the member may also type their own answer. Only a write job working a quest or an epic may ask; anything else decides alone and tags the quest `needs-answer`.",
    annotations: { readOnlyHint: false, destructiveHint: false },
    schema: {
      params: agentAskInputSchema,
      result: z.object({
        held: z.boolean(),
        message: z.text(),
      }),
    },
    handler: async ({ params }) => {
      const key = await this.jobKeys.current();
      if (!key || this.jobKeys.chatCall() || key.chatSessionId) {
        throw new ForbiddenError(
          "Only an agent job may ask a member: a chat asks in its reply",
        );
      }
      const job = await this.jobs.findOne({ where: { id: { eq: key.jobId } } });
      if (!job) throw new ForbiddenError("This key's job is gone");
      const mayAsk = AgentAskPolicy.mayAsk({
        mode: job.input.source?.mode,
        ...(key.questNumber !== undefined
          ? { questNumber: key.questNumber }
          : {}),
        ...(key.epicNumber !== undefined ? { epicNumber: key.epicNumber } : {}),
        ...(job.prompt ? { prompt: job.prompt } : {}),
        ...(job.subjectType ? { subjectType: job.subjectType } : {}),
      });
      if (!mayAsk) throw new ForbiddenError(AgentAskPolicy.REFUSAL);
      for (const question of params.questions) {
        if (
          question.recommended &&
          !question.options.some((it) => it.label === question.recommended)
        ) {
          throw new BadRequestError(
            `The recommended option "${question.recommended}" is not one of the question's options`,
          );
        }
      }
      await this.asks.hold(job, key.questNumber, params);
      return {
        held: true,
        message:
          "Question held for a member. End your turn now; the answer arrives as your next message.",
      };
    },
  });
}
