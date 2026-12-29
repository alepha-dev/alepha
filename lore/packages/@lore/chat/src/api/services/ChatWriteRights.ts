import { ProjectSecurityService } from "@lore/core/api";
import { $inject } from "alepha";
import { $repository } from "alepha/orm";
import { ForbiddenError } from "alepha/server";

import type { ChatRoom } from "../entities/chatRooms.ts";
import { chatSessions } from "../entities/chatSessions.ts";

/**
 * The rights a session that writes takes (#Q6477), those of Lore's build
 * prompts. Read again at every message and every decision: a member who lost
 * one no longer works through the session.
 */
export class ChatWriteRights {
  protected static readonly NEEDS = ["machine:read", "quest:update"];

  protected readonly projectSecurity = $inject(ProjectSecurityService);
  protected readonly sessions = $repository(chatSessions);

  /**
   * Whether the member's session of a room writes.
   */
  public async writesIn(
    room: Pick<ChatRoom, "id" | "agent">,
    userId: string,
  ): Promise<boolean> {
    const session = await this.sessions.findOne({
      where: {
        roomId: { eq: room.id },
        userId: { eq: userId },
        agentKey: { eq: room.agent ?? "lore" },
      },
    });
    return session?.sourceOverride === "write";
  }

  /**
   * Why the member may not write, or nothing.
   */
  public async refusal(
    projectId: number,
    userId: string,
  ): Promise<string | undefined> {
    const held = await this.projectSecurity.permissionsIn(projectId, userId);
    const lacks = ChatWriteRights.NEEDS.filter(
      (it) => !this.projectSecurity.grants(held, it),
    );
    return lacks.length
      ? `A read-write session requires the ${lacks.join(" and ")} permission`
      : undefined;
  }

  public async assert(projectId: number, userId: string): Promise<void> {
    const refusal = await this.refusal(projectId, userId);
    if (refusal) throw new ForbiddenError(refusal);
  }
}
