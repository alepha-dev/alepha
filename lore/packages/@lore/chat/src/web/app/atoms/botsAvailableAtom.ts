import { $atom, z } from "alepha";

/**
 * Whether the current project can run bots (#Q5262): it holds or borrows a
 * machine, and an account with the `agent` capability. Read by the Bots
 * tab's predicate under Settings > Members; loaded by `ChatLiveFeed`.
 */
export const botsAvailableAtom = $atom({
  name: "lore.chat.botsAvailable",
  schema: z.object({
    projectId: z.integer(),
    available: z.boolean(),
  }),
  default: { projectId: 0, available: false },
});
