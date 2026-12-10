import { $inject } from "alepha";
import { BackgroundTaskProvider } from "alepha/background";
import { $repository } from "alepha/orm";
import type { UserAccountToken } from "alepha/security";
import { ConflictError } from "alepha/server";

import { chatAgents } from "../entities/chatAgents.ts";
import type { ChatMessage } from "../entities/chatMessages.ts";
import type { ChatRoom } from "../entities/chatRooms.ts";
import { ChatHostSessions } from "./ChatHostSessions.ts";
import { ChatPendingCallService } from "./ChatPendingCallService.ts";

/**
 * Runs an agent a member mentioned in a room (#E161, #Q3930, #Q4893, #Q4899):
 * every chat turn and confirmation-card decision runs on the project's Agent
 * host via {@link ChatHostSessions} and {@link ChatPendingCallService}.
 */
export class ChatAgentRunner {
  protected readonly agents = $repository(chatAgents);
  protected readonly background = $inject(BackgroundTaskProvider);
  protected readonly hostSessions = $inject(ChatHostSessions);
  protected readonly pendingCalls = $inject(ChatPendingCallService);

  /**
   * Answer `trigger`, a member's message naming `handle`, on the project's
   * Agent host session engine (#Q4893).
   */
  public async start(
    room: ChatRoom,
    trigger: ChatMessage,
    user: UserAccountToken,
    handle: string,
  ): Promise<void> {
    const normalized = handle.toLowerCase();
    const agentRow =
      normalized === "lore"
        ? undefined
        : await this.agents.findOne({
            where: {
              projectId: { eq: room.projectId },
              handle: { eq: normalized },
              deletedAt: { isNull: true },
            },
          });
    if (normalized !== "lore" && !agentRow) {
      return;
    }
    await this.hostSessions.startTurn(room, trigger, user, {
      handle: agentRow?.handle ?? "lore",
      agent: agentRow ?? undefined,
    });
  }

  /**
   * The mentioner approves or denies the write the run paused on (#Q4896);
   * nobody else may, as the run is theirs.
   */
  public async decide(
    projectId: number,
    roomId: string,
    messageId: string,
    user: UserAccountToken,
    decision: "approve" | "deny",
  ): Promise<void> {
    const handled = await this.pendingCalls.decide(
      projectId,
      roomId,
      messageId,
      user,
      decision,
    );
    if (!handled) {
      throw new ConflictError("This answer is not waiting for a decision");
    }
  }

  /**
   * Waits for every background turn started so far to finish. Used by tests.
   */
  public async settled(): Promise<void> {
    await this.background.flush();
  }
}
