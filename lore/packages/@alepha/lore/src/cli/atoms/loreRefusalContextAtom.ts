import { $atom, z } from "alepha";

import type { LoreRefusalContext } from "../services/LoreRefusals.ts";

/**
 * Ambient refusal context for the currently running `lore` CLI command.
 *
 * Scoped and restored in `LoreRefusals.guard()`'s `try/finally` so repeated
 * `CliProvider.run()` invocations on one container never leak project names.
 */
export const loreRefusalContextAtom = $atom({
  name: "alepha.lore.cli.refusal.context",
  schema: z
    .object({
      project: z.string().optional(),
    })
    .optional(),
});

declare module "alepha" {
  interface State {
    [loreRefusalContextAtom.key]?: LoreRefusalContext;
  }
}
