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
   * The computed slots not decided yet.
   */
  pendingSlots?: string[];
  /**
   * Decided computed tiles buffered until every slot settles (or `done`
   * arrives) so out-of-order multi-span tiles and dropped slots never reflow
   * already-painted cards (#Q5633).
   */
  stagedCards?: DashboardCardResource[];
  stagedValues?: DashboardCardValue[];
  refreshedAt?: string;
}

/**
 * Fold one event of the board's value stream into the board (#Q5144, #Q5633).
 *
 * - `values` fills the cards it names in place (stored board), keeping every
 *   other value;
 * - `slots` prepares the computed board's staging buffer without blanking or
 *   reflowing the loading skeleton;
 * - `decisions` accumulates decided tiles in slot reading order and drops
 *   decided slots from `pendingSlots`, committing the full board atomically
 *   once every slot is decided so out-of-order multi-span tiles never cause
 *   mid-stream layout shifts;
 * - `done` commits any staged tiles, stamps the read, and leaves nothing
 *   pending.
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
      if (slots.length === 0) {
        return {
          ...board,
          cards: [],
          values: [],
          slots,
          pendingSlots: [],
          stagedCards: undefined,
          stagedValues: undefined,
        };
      }
      return {
        ...board,
        cards: [],
        values: undefined,
        slots,
        pendingSlots: slots,
        stagedCards: [],
        stagedValues: [],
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
      const baseCards = board.stagedCards ?? board.cards;
      const baseValues = board.stagedValues ?? board.values ?? [];
      const cards = [...baseCards, ...kept.map((it) => it.card!)]
        .sort((a, b) => rank(a) - rank(b))
        .map((card, position) => ({ ...card, position }));
      const values = [
        ...baseValues,
        ...kept.flatMap((it) => (it.value ? [it.value] : [])),
      ];
      const decided = new Set(decisions.map((it) => it.slot));
      const pendingSlots = (board.pendingSlots ?? []).filter(
        (slot) => !decided.has(slot),
      );
      if (pendingSlots.length === 0) {
        return {
          ...board,
          cards,
          values,
          pendingSlots,
          stagedCards: undefined,
          stagedValues: undefined,
        };
      }
      return {
        ...board,
        pendingSlots,
        stagedCards: cards,
        stagedValues: values,
      };
    }
    case "done": {
      const hasStaged = board.stagedCards !== undefined;
      return {
        ...board,
        cards: hasStaged ? board.stagedCards! : board.cards,
        values: hasStaged ? (board.stagedValues ?? []) : (board.values ?? []),
        pendingSlots: board.pendingSlots === undefined ? undefined : [],
        stagedCards: undefined,
        stagedValues: undefined,
        refreshedAt: event.refreshedAt ?? board.refreshedAt,
      };
    }
  }
};
