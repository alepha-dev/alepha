import type { CollisionDetection } from "@alepha/ui/sortable";

/**
 * Where a session dragged in the Bots sidebar lands (#Q6599), as what it is
 * over:
 *
 * - a pinned session: just above it;
 * - `pinned`: at the end of Pinned, or its only place when no row is drawn;
 * - `unpinned`: out of Pinned;
 * - itself: nowhere, the drop changes nothing.
 *
 * Only the pointer's height counts: the list is one column.
 */
export const sessionDropTarget =
  (options: {
    /**
     * The pinned rows drawn, top to bottom.
     */
    pinnedIds: string[];
    /**
     * Whether this session may leave Pinned.
     */
    canUnpin: boolean;
  }): CollisionDetection =>
  ({ active, pointerCoordinates, droppableRects }) => {
    const y = pointerCoordinates?.y;
    const below = droppableRects.get("unpinned");
    if (y === undefined || !below) return [];
    const from = options.pinnedIds.indexOf(String(active.id));
    const stay = [{ id: active.id }];
    if (y >= below.top) {
      return from >= 0 && options.canUnpin ? [{ id: "unpinned" }] : stay;
    }
    if (!droppableRects.has("pinned")) return [];
    const under = options.pinnedIds.findIndex((id) => {
      const rect = droppableRects.get(id);
      return rect !== undefined && y < rect.top + rect.height / 2;
    });
    const to = under < 0 ? options.pinnedIds.length : under;
    // Just above or just under itself.
    if (from >= 0 && (to === from || to === from + 1)) return stay;
    return [{ id: options.pinnedIds[to] ?? "pinned" }];
  };
