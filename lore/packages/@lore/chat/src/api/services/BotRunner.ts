import type { ProjectRosterEntry } from "@lore/core/api";
import { $inject } from "alepha";
import { BackgroundTaskProvider } from "alepha/background";
import type { UserAccountToken } from "alepha/security";
import { ConflictError } from "alepha/server";

import type { Bot } from "../entities/bots.ts";
import type { ChatMessage } from "../entities/chatMessages.ts";
import type { ChatRoom } from "../entities/chatRooms.ts";
import type { BotEngineResolved } from "./BotEngine.ts";
import { ChatHostSessions } from "./ChatHostSessions.ts";
import { ChatPendingCallService } from "./ChatPendingCallService.ts";

/**
 * Runs an agent a member mentioned in a room (#E161, #Q3930, #Q4893, #Q4899):
 * every chat turn and confirmation-card decision runs on the project's Agent
 * host via {@link ChatHostSessions} and {@link ChatPendingCallService}.
 */
export class BotRunner {
  protected readonly background = $inject(BackgroundTaskProvider);
  protected readonly hostSessions = $inject(ChatHostSessions);
  protected readonly pendingCalls = $inject(ChatPendingCallService);

  /**
   * Answer `trigger`, a member's message naming the bot `target`, on the
   * project's Agent host session engine (#Q4893). The send that starts it
   * read the bot's row (none for `lore`), its engine and the roster already,
   * and passes them (#Q5995).
   */
  public async start(
    room: ChatRoom,
    trigger: ChatMessage,
    user: UserAccountToken,
    target: {
      handle: string;
      agent?: Bot;
      resolved?: BotEngineResolved;
      roster?: ProjectRosterEntry[];
    },
  ): Promise<void> {
    if (target.handle !== "lore" && !target.agent) {
      return;
    }
    await this.hostSessions.startTurn(
      room,
      trigger,
      user,
      { handle: target.agent?.handle ?? "lore", agent: target.agent },
      { resolved: target.resolved, roster: target.roster },
    );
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
