import { $repository } from "alepha/orm";

import type { ChatRoom } from "../entities/chatRooms.ts";
import { chatSessionOrders } from "../entities/chatSessionOrders.ts";

/**
 * A pinned room, as far as its place among the others goes.
 */
export type PinnedRoom = Pick<ChatRoom, "id" | "pinnedAt" | "updatedAt">;

/**
 * Each member's own order of a project's pinned sessions (#Q6599).
 */
export class ChatSessionOrderService {
  protected readonly orders = $repository(chatSessionOrders);

  /**
   * The rooms as this member sees them: the ones they never placed first,
   * the newest pin on top, then the others where they put them. `position`
   * is set on a placed one, counted from 0.
   */
  public async arrange<Room extends PinnedRoom>(
    projectId: number,
    userId: string,
    rooms: Room[],
  ): Promise<Array<{ room: Room; position?: number }>> {
    if (rooms.length === 0) return [];
    const row = await this.orders.findOne({
      where: { projectId: { eq: projectId }, userId: { eq: userId } },
    });
    const byId = new Map(rooms.map((room) => [room.id, room]));
    const placed = (row?.pins ?? []).flatMap((pin) => {
      const room = byId.get(pin.roomId);
      // Pinned again since: a new one.
      return room && this.samePin(room.pinnedAt, pin.pinnedAt) ? [room] : [];
    });
    const placedIds = new Set(placed.map((room) => room.id));
    return [
      ...rooms
        .filter((room) => !placedIds.has(room.id))
        .sort((a, b) =>
          (b.pinnedAt ?? b.updatedAt).localeCompare(a.pinnedAt ?? a.updatedAt),
        )
        .map((room) => ({ room })),
      ...placed.map((room, position) => ({ room, position })),
    ];
  }

  /**
   * Saves the order of `roomIds`, among `rooms`: every room this member has
   * pinned. A list that shows some of them only (one bot's) moves those among
   * the places they held, and leaves the others where they are. An id that is
   * not pinned any more is passed over.
   */
  public async save(
    projectId: number,
    userId: string,
    rooms: PinnedRoom[],
    roomIds: string[],
  ): Promise<void> {
    const current = (await this.arrange(projectId, userId, rooms)).map(
      (it) => it.room,
    );
    const byId = new Map(current.map((room) => [room.id, room]));
    const moved = [...new Set(roomIds)].flatMap((id) => byId.get(id) ?? []);
    const movedIds = new Set(moved.map((room) => room.id));
    const next = moved.values();
    const pins = current.flatMap((room) => {
      const placed = movedIds.has(room.id) ? next.next().value! : room;
      return placed.pinnedAt
        ? [{ roomId: placed.id, pinnedAt: placed.pinnedAt }]
        : [];
    });
    await this.orders.upsert(
      { projectId, userId, pins },
      { target: ["projectId", "userId"], set: { pins } },
    );
  }

  protected samePin(a: string | undefined, b: string): boolean {
    return a !== undefined && Date.parse(a) === Date.parse(b);
  }
}
