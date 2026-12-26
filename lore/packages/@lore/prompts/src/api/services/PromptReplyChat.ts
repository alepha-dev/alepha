import { AgentJobs, ChatRoomPosts, type HostJobSummary } from "@lore/core/api";
import { hostJobs, isQuietReply } from "@lore/core/schemas";
import { $hook, $inject } from "alepha";
import { $logger } from "alepha/logger";
import { $repository } from "alepha/orm";

import { prompts } from "../entities/prompts.ts";

/**
 * A `room` arg posts a succeeded prompt run's final reply into that chat room
 * as `prompts.chatAgent` (else `@lore`) through core's `ChatRoomPosts` port,
 * seeding the room's `chat_sessions` row with the job's session and exact
 * workspace so a member can continue the conversation in chat (#E202, #Q4900).
 *
 * - Only a succeeded agent job while Prompts is on, and never a quiet reply,
 *   one ending on `NOTHING_TO_REPORT` (#Q4997).
 * - Room access (including private-room membership) is verified at post time
 *   inside `@lore/chat`; a refusal writes a warning on the job instead of
 *   leaking or posting.
 */
export class PromptReplyChat {
  protected readonly log = $logger();
  protected readonly agents = $inject(AgentJobs);
  protected readonly chatRoomPosts = $inject(ChatRoomPosts);
  protected readonly prompts = $repository(prompts);
  protected readonly jobs = $repository(hostJobs);

  protected readonly onJobEnded = $hook({
    on: "host:job:ended",
    handler: async ({ job }) => {
      if (job.kind !== "agent" || job.status !== "succeeded") return;
      const room = job.args?.find((it) => it.type === "room");
      if (!room || isQuietReply(job.result)) return;
      if (!(await this.agents.isOn(job.projectId))) return;
      await this.post(job, room.value).catch((error) =>
        this.log.warn("A run's reply could not be posted to chat", {
          job: job.id,
          error,
        }),
      );
    },
  });

  /**
   * Posts the job's reply into `roomValue` (a room UUID or `"personal"`), or
   * records a warning on the job explaining why it was not posted.
   */
  public async post(job: HostJobSummary, roomValue: string): Promise<boolean> {
    if (!job.startedBy) {
      await this.warn(
        job,
        "The reply was not posted to chat: the run has no starter",
      );
      return false;
    }
    const row = job.prompt
      ? await this.prompts.findOne({
          where: {
            projectId: { eq: job.projectId },
            name: { eq: job.prompt },
          },
        })
      : undefined;

    const reply =
      job.result === undefined
        ? "_The reply was not captured: the Agent host runs a Bay that returns none. Upgrade Bay on that host; the job's page has its log._"
        : job.result.trim() || "_The prompt run completed with no reply._";
    const body = job.resultTruncated
      ? `${reply}\n\n_The reply was cut: open the job in Lore for the rest._`
      : reply;

    const outcome = await this.chatRoomPosts.postPromptReply({
      projectId: job.projectId,
      roomId: roomValue,
      // Only a prompt has a `room` arg: a job with none keeps to itself.
      prompt: {
        name: job.prompt ?? job.id,
        ...(row?.title ? { title: row.title } : {}),
      },
      ...(row?.chatAgent ? { agentHandle: row.chatAgent } : {}),
      body,
      jobId: job.id,
      ...(job.input.session?.id ? { sessionId: job.input.session.id } : {}),
      ...(job.machineId ? { hostId: job.machineId } : {}),
      ...(job.input.agent ? { agentCli: job.input.agent } : {}),
      ...(job.input.workspace ? { workspace: job.input.workspace } : {}),
      startedBy: job.startedBy,
    });
    if (!outcome.posted) {
      await this.warn(
        job,
        `The reply was not posted to chat: ${outcome.reason}`,
      );
      return false;
    }
    return true;
  }

  protected async warn(job: HostJobSummary, line: string): Promise<void> {
    const warning = [job.warning, line]
      .filter(Boolean)
      .join(" ")
      .slice(0, 2000);
    await this.jobs.updateById(job.id, { warning });
  }
}
