import { z } from "alepha";

/**
 * Options for the `build` capability (#E219).
 *
 * Build is git hosting only — Quality lives permanently in `@lore/core`
 * under `reports.quality` — so `build` has no sub-options.
 */
export const buildCapabilityOptionsSchema = z.object({});
