import { type Infer, z } from "alepha";

import { storedCardSchema } from "../../schemas/cards/storedCardSchema.ts";

/**
 * How a stored `card` tile is read back (#Q5928): loosely, its blocks left as
 * records, so a block this version does not know costs that block and never
 * the tile. The view narrows them one by one with `CardFormat.narrow`.
 */
export const storedCardTileFiltersSchema = z.object({
  card: storedCardSchema.optional(),
});

export type StoredCardTileFilters = Infer<typeof storedCardTileFiltersSchema>;
