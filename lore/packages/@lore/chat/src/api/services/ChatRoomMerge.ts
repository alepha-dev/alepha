import {
  type ProjectMergeConflict,
  ProjectMergeService,
  type ProjectMergeTable,
  ProjectMergeTables,
  projectMergeWrite,
} from "@lore/core/api";
import { $inject } from "alepha";
import { $repository } from "alepha/orm";

import { botMemories } from "../entities/botMemories.ts";
import { bots } from "../entities/bots.ts";
import { chatPendingCalls } from "../entities/chatPendingCalls.ts";
import { chatRooms } from "../entities/chatRooms.ts";
import { chatSessionOrders } from "../entities/chatSessionOrders.ts";
import { chatSessions } from "../entities/chatSessions.ts";
import { chatSessionWakes } from "../entities/chatSessionWakes.ts";

/**
 * Rooms move with a merged project (#E161). Members, messages and the rest
 * hang off a room, not a project, so they move with it.
 *
 * Both projects have a `general` and a name is unique per project: the
 * merged-in room takes the merge's own free name, `general (2)`, the rule
 * every renamed name follows (`ProjectMergeTables`), and stops being the
 * project's room (#Q5757): the target's `#general` stays the one room every
 * member is in, and the merged-in one becomes an open room like any other.
 *
 * A project's agents (#E170) move too, deleted ones included, since past
 * answers point at them. Two live agents with one handle is a conflict that
 * refuses the merge: a handle is what people type, and renaming one to
 * `jarvis (2)` would leave a handle no message can mention. A deleted
 * agent has no handle and never collides. A built-in's memory (#Q5993) moves
 * when the target's bot has none; else the target's stays the bot's, and the
 * merged-in one is a folio of the project like any other.
 */
export class ChatRoomMerge {
  protected static readonly moved: ProjectMergeTable[] = [
    {
      kind: "chat room",
      entity: chatRooms,
      keys: ["name"],
      onCollision: "rename",
    },
    { kind: "bot", entity: bots },
    { kind: "chat session", entity: chatSessions },
    { kind: "chat pending call", entity: chatPendingCalls },
    { kind: "chat session wake", entity: chatSessionWakes },
    {
      kind: "bot memory",
      entity: botMemories,
      keys: ["handle"],
      onCollision: "keepTarget",
    },
    {
      kind: "session order",
      entity: chatSessionOrders,
      keys: ["userId"],
      onCollision: "keepTarget",
    },
  ];

  protected readonly agents = $repository(bots);
  protected readonly rooms = $repository(chatRooms);

  protected readonly merge = $inject(ProjectMergeService);
  protected readonly tables = $inject(ProjectMergeTables);

  constructor() {
    this.tables.prepare(ChatRoomMerge.moved);
    this.merge.registerStep({
      order: 40,
      name: "chat",
      tables: [
        "chat_rooms",
        "bots",
        "chat_sessions",
        "chat_pending_calls",
        "chat_session_wakes",
        "bot_memories",
        "chat_session_orders",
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
        const wakes = await this.tables.move(context, ChatRoomMerge.moved[4]!);
        const memories = await this.tables.move(
          context,
          ChatRoomMerge.moved[5]!,
        );
        const orders = await this.tables.move(context, ChatRoomMerge.moved[6]!);
        const targetGeneral = await this.rooms.findOne({
          where: {
            projectId: { eq: context.targetProjectId },
            isDefault: { eq: true },
          },
        });
        const demoted = targetGeneral
          ? [
              this.rooms.updateStatement(
                {
                  projectId: { eq: context.sourceProjectId },
                  isDefault: { eq: true },
                } as never,
                { isDefault: false } as never,
                projectMergeWrite,
              ),
            ]
          : [];
        return {
          moved: {
            chat_rooms: result.moved,
            bots: agents.moved,
            chat_sessions: sessions.moved,
            chat_pending_calls: pendingCalls.moved,
            chat_session_wakes: wakes.moved,
            bot_memories: memories.moved,
            chat_session_orders: orders.moved,
          },
          renumbered: [],
          joined: [],
          changed: [...result.changed, ...memories.changed, ...orders.changed],
          conflicts: [
            ...result.conflicts,
            ...(await this.agentConflicts(
              context.sourceProjectId,
              context.targetProjectId,
            )),
          ],
          statements: [
            ...demoted,
            ...result.statements,
            ...agents.statements,
            ...sessions.statements,
            ...pendingCalls.statements,
            ...wakes.statements,
            ...memories.statements,
            ...orders.statements,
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
        where: { projectId: { eq: projectId } },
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
        ? [{ kind: "bot", key: it.handle!, sourceId: it.id, targetId }]
        : [];
    });
  }
}
