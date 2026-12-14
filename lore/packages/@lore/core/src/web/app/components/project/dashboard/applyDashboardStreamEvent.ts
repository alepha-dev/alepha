import type { DashboardCardResource } from "../../../../../api/schemas/dashboardCardResourceSchema.ts";
import type { DashboardCardValue } from "../../../../../api/schemas/dashboardCardValueSchema.ts";
import type { DashboardStreamEvent } from "../../../../../api/schemas/dashboardStreamEventSchema.ts";

/**
 * What of the board a stream event changes.
 */
export interface DashboardStreamState {
  cards: DashboardCardResource[];
  values?: DashboardCardValue[];
  /**
   * The computed board's slots, in reading order, once the stream named
   * them. Absent on a stored board.
   */
  slots?: string[];
  /**
   * The computed slots not decided yet, each drawn as a skeleton tile.
   */
  pendingSlots?: string[];
  refreshedAt?: string;
}

/**
 * Fold one event of the board's value stream into the board (#Q5144).
 *
 * - `values` fills the cards it names, keeping every other value;
 * - `slots` starts the computed board over: no tile, one pending per slot;
 * - `decisions` places each decided tile in its slot's reading order and
 *   drops each decided slot from the pending ones, whether it kept a tile
 *   or not;
 * - `done` stamps the read and leaves nothing pending.
 */
export const applyDashboardStreamEvent = <T extends DashboardStreamState>(
  board: T,
  event: DashboardStreamEvent,
): T => {
  switch (event.type) {
    case "values": {
      const byCard = new Map(
        (board.values ?? []).map((value) => [value.cardId, value]),
      );
      for (const value of event.values ?? []) byCard.set(value.cardId, value);
      return { ...board, values: [...byCard.values()] };
    }
    case "slots": {
      const slots = event.slots ?? [];
      return {
        ...board,
        cards: [],
        values: [],
        slots,
        pendingSlots: slots,
      };
    }
    case "decisions": {
      const decisions = event.decisions ?? [];
      const order = board.slots ?? [];
      const rank = (card: DashboardCardResource) => {
        const at = order.indexOf(card.slot ?? "");
        return at === -1 ? order.length : at;
      };
      const kept = decisions.filter((it) => it.card);
      const cards = [...board.cards, ...kept.map((it) => it.card!)]
        .sort((a, b) => rank(a) - rank(b))
        .map((card, position) => ({ ...card, position }));
      const values = [
        ...(board.values ?? []),
        ...kept.flatMap((it) => (it.value ? [it.value] : [])),
      ];
      const decided = new Set(decisions.map((it) => it.slot));
      return {
        ...board,
        cards,
        values,
        pendingSlots: (board.pendingSlots ?? []).filter(
          (slot) => !decided.has(slot),
        ),
      };
    }
    case "done":
      return {
        ...board,
        values: board.values ?? [],
        pendingSlots: board.pendingSlots === undefined ? undefined : [],
        refreshedAt: event.refreshedAt ?? board.refreshedAt,
      };
  }
};
