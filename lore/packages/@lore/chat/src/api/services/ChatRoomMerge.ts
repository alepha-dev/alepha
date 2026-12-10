import {
  type ProjectMergeConflict,
  ProjectMergeService,
  type ProjectMergeTable,
  ProjectMergeTables,
} from "@lore/core/api";
import { $inject } from "alepha";
import { $repository } from "alepha/orm";

import { chatAgents } from "../entities/chatAgents.ts";
import { chatPendingCalls } from "../entities/chatPendingCalls.ts";
import { chatRooms } from "../entities/chatRooms.ts";
import { chatSessions } from "../entities/chatSessions.ts";
import { chatTelegramBots } from "../entities/chatTelegramBots.ts";
import { chatTelegramLinks } from "../entities/chatTelegramLinks.ts";

/**
 * Rooms move with a merged project (#E161). Members, messages and the rest
 * hang off a room, not a project, so they move with it.
 *
 * Both projects have a `general` and a name is unique per project: the
 * merged-in room takes the merge's own free name, `general (2)`, the rule
 * every renamed name follows (`ProjectMergeTables`).
 *
 * A project's agents (#E170) move too, deleted ones included, since past
 * answers point at them. Two live agents with one handle is a conflict that
 * refuses the merge: a handle is what people type, and renaming one to
 * `jarvis (2)` would leave a handle no message can mention. A deleted
 * agent has no handle and never collides.
 */
export class ChatRoomMerge {
  protected static readonly moved: ProjectMergeTable[] = [
    {
      kind: "chat room",
      entity: chatRooms,
      keys: ["name"],
      onCollision: "rename",
    },
    { kind: "chat agent", entity: chatAgents },
    { kind: "chat session", entity: chatSessions },
    { kind: "chat pending call", entity: chatPendingCalls },
    {
      kind: "chat telegram bot",
      entity: chatTelegramBots,
      keys: [],
      onCollision: "keepTarget",
    },
    {
      kind: "chat telegram link",
      entity: chatTelegramLinks,
      keys: ["userId"],
      onCollision: "keepTarget",
    },
  ];

  protected readonly agents = $repository(chatAgents);

  protected readonly merge = $inject(ProjectMergeService);
  protected readonly tables = $inject(ProjectMergeTables);

  constructor() {
    this.tables.prepare(ChatRoomMerge.moved);
    this.merge.registerStep({
      order: 40,
      name: "chat",
      tables: [
        "chat_rooms",
        "chat_agents",
        "chat_sessions",
        "chat_pending_calls",
        "chat_telegram_bots",
        "chat_telegram_links",
      ],
      plan: async (context) => {
        const result = await this.tables.move(context, ChatRoomMerge.moved[0]!);
        const agents = await this.tables.move(context, ChatRoomMerge.moved[1]!);
        const sessions = await this.tables.move(
          context,
          ChatRoomMerge.moved[2]!,
        );
        const pendingCalls = await this.tables.move(
          context,
          ChatRoomMerge.moved[3]!,
        );
        const telegramBots = await this.tables.move(
          context,
          ChatRoomMerge.moved[4]!,
        );
        const telegramLinks = await this.tables.move(
          context,
          ChatRoomMerge.moved[5]!,
        );
        return {
          moved: {
            chat_rooms: result.moved,
            chat_agents: agents.moved,
            chat_sessions: sessions.moved,
            chat_pending_calls: pendingCalls.moved,
            chat_telegram_bots: telegramBots.moved,
            chat_telegram_links: telegramLinks.moved,
          },
          renumbered: [],
          joined: [],
          changed: [
            ...result.changed,
            ...telegramBots.changed,
            ...telegramLinks.changed,
          ],
          conflicts: [
            ...result.conflicts,
            ...(await this.agentConflicts(
              context.sourceProjectId,
              context.targetProjectId,
            )),
          ],
          statements: [
            ...result.statements,
            ...agents.statements,
            ...sessions.statements,
            ...pendingCalls.statements,
            ...telegramBots.statements,
            ...telegramLinks.statements,
          ],
        };
      },
    });
  }

  /**
   * The live handles both projects hold.
   */
  protected async agentConflicts(
    sourceProjectId: number,
    targetProjectId: number,
  ): Promise<ProjectMergeConflict[]> {
    const live = (projectId: number) =>
      this.agents.findMany({
        where: { projectId: { eq: projectId }, deletedAt: { isNull: true } },
        columns: ["id", "handle"],
      });
    const [source, target] = await Promise.all([
      live(sourceProjectId),
      live(targetProjectId),
    ]);
    const byHandle = new Map(target.map((it) => [it.handle, it.id]));
    return source.flatMap((it) => {
      const targetId = it.handle ? byHandle.get(it.handle) : undefined;
      return targetId
        ? [{ kind: "chat agent", key: it.handle!, sourceId: it.id, targetId }]
        : [];
    });
  }
}
