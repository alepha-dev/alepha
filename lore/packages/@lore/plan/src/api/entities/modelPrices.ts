import { type Infer, z } from "alepha";
import { $entity, db } from "alepha/orm";

/**
 * What a model costs at API prices, per million tokens (#E212, #Q5136): the
 * instance's price table, edited in Admin > Model prices and seeded with
 * current prices by its migration. A usage entry with tokens and no dollars
 * of its own is priced from the row naming its model, matched on the exact
 * id, then on a row's `aliases`; never guessed.
 *
 * Instance-wide, not a project's: nothing references it, and an entry keeps
 * the id of the row it was priced with (`quest_usage.priceRef`), not a
 * foreign key, so a row edited or deleted later recomputes nothing.
 */
export const modelPrices = $entity({
  name: "model_prices",
  schema: z.object({
    id: db.primaryKey(z.uuid()),
    createdAt: db.createdAt(),
    updatedAt: db.updatedAt(),
    /**
     * The model id an agent reports (`claude-opus-5-5`).
     */
    model: z.string().min(1).max(128),
    /**
     * Other ids for the same model: a dated id, a display name.
     */
    aliases: db.default(z.array(z.string().max(128)).max(32), []),
    /**
     * Dollars per million fresh input tokens.
     */
    inputPerMTok: z.number().min(0),
    outputPerMTok: z.number().min(0),
    /**
     * Dollars per million tokens read from, and written to, the prompt
     * cache. Absent: the cache's tokens are priced as fresh input.
     */
    cacheReadPerMTok: z.number().min(0).optional(),
    cacheWritePerMTok: z.number().min(0).optional(),
    /**
     * Dollars per request, for a model billed by the request.
     */
    perRequest: z.number().min(0).optional(),
  }),
  indexes: [{ columns: ["model"], unique: true }],
});

export type ModelPrice = Infer<typeof modelPrices.schema>;
