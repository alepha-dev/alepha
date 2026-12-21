import { $inject } from "alepha";
import { BadRequestError } from "alepha/server";

import { CardFormat } from "../../schemas/cards/CardFormat.ts";
import type { CardTileFilters } from "../schemas/cardTileFiltersSchema.ts";
import type { DashboardCardValue } from "../schemas/dashboardCardValueSchema.ts";
import { DashboardMetricRegistry } from "./DashboardMetricRegistry.ts";
import type {
  DashboardMetricResolver,
  DashboardResolvable,
} from "./DashboardMetricResolver.ts";

/**
 * The Bot card tile (#E252): a card of display blocks a bot wrote, or one
 * pinned from a chat. The card is the tile's own `filters.card`, which the
 * renderer reads without waiting for this, as a note's markdown is.
 */
export class CardTileMetric implements DashboardMetricResolver {
  protected readonly dashboard = $inject(DashboardMetricRegistry);

  constructor() {
    this.dashboard.register(this);
  }

  readonly metric = "card";

  /**
   * What the schema cannot say: no input block, since it resumes a bot's
   * turn and a dashboard has none, and the format's own bounds.
   */
  async checkFilters(
    _projectId: number,
    filters: Record<string, unknown>,
  ): Promise<void> {
    const card = (filters as CardTileFilters).card;
    if (!card) return;
    const index = card.blocks.findIndex((block) =>
      CardFormat.INPUT_TYPES.has(block.type),
    );
    if (index >= 0) {
      throw new BadRequestError(
        `Invalid filters for metric card: card.blocks[${index}]: a dashboard tile takes no input, so it holds display blocks only, never ${card.blocks[index]!.type}.`,
      );
    }
    const refusal = CardFormat.refusalOf(card);
    if (refusal) {
      throw new BadRequestError(
        `Invalid filters for metric card: card${refusal.startsWith("blocks") ? "." : ": "}${refusal}`,
      );
    }
  }

  async resolveAll(
    cards: DashboardResolvable[],
  ): Promise<
    Map<number, Omit<DashboardCardValue, "cardId" | "ok" | "scopeNames">>
  > {
    return new Map(
      cards.map((entry) => [
        entry.card.id,
        entry.filters.card
          ? { detail: {} }
          : { empty: "noData" as const, detail: {} },
      ]),
    );
  }
}
