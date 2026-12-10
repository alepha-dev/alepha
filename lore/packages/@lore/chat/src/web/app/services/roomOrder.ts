import type { ChatRoomResource } from "../../../schemas/index.ts";

/**
 * The room list's three filters (#Q3929). The mockup's People and Linked
 * filters are not V1.
 */
export type ChatRoomFilter = "all" | "unread" | "private";

export interface ChatRoomUnread {
  unread: number;
  mentions: number;
}

// alepha-allow no-module-code: a plain helper module the page imports directly, not a DI service: no container builds it, so there is nothing to substitute
/**
 * The room list of the Chat page, in one flat ordered list (#E161, #Q3929,
 * #Q4940).
 *
 * Rooms a manager placed by dragging come first in `position` order, then
 * unplaced rooms oldest first with the name breaking ties: a room keeps its
 * place whatever is said in it, so a message sent or received never moves a
 * row under the pointer. Unread is shown on the row (bold, a count), not by
 * its place.
 */
export const orderRooms = (
  rooms: ChatRoomResource[],
  unread: ReadonlyMap<string, ChatRoomUnread>,
  options: { filter: ChatRoomFilter },
): ChatRoomResource[] => {
  const unreadOf = (room: ChatRoomResource) => unread.get(room.id)?.unread ?? 0;
  const kept = rooms.filter((room) => {
    if (options.filter === "unread") return unreadOf(room) > 0;
    if (options.filter === "private") return room.private;
    return true;
  });

  // The order someone set by dragging first, then the rooms never placed,
  // oldest first, the name breaking a tie: a new room joins the end.
  return [...kept].sort((a, b) => {
    const placed =
      Number(b.position !== undefined) - Number(a.position !== undefined);
    if (placed !== 0) return placed;
    if (a.position !== undefined && b.position !== undefined) {
      const byPosition = a.position - b.position;
      if (byPosition !== 0) return byPosition;
    }
    return (
      a.createdAt.localeCompare(b.createdAt) || a.name.localeCompare(b.name)
    );
  });
};
