import { type Infer, z } from "alepha";

import { cardSchema } from "../../schemas/cards/cardSchema.ts";

/**
 * The `card` dashboard metric's filters (#Q5928): the card the tile holds,
 * in the format of a bot's answer (#E249). Strict, so a write is checked and
 * `dashboard_metric_catalog` publishes the whole format; what the schema
 * cannot say is `CardTileMetric.checkFilters`'.
 */
export const cardTileFiltersSchema = z.object({
  card: cardSchema.optional(),
});

export type CardTileFilters = Infer<typeof cardTileFiltersSchema>;
