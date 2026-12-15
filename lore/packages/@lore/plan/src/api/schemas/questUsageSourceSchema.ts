import { type Infer, z } from "alepha";

/**
 * Where a quest usage entry's figures come from (#E212), which is how much
 * they are trusted:
 *
 * - `job`: an agent job's own totals, as its agent CLI said at its end and
 *   Bay sent; written by Lore when the job ends, never by a caller.
 * - `measured`: read from the agent session's local log by the CLI
 *   (`lore quest usage add`).
 * - `self-reported`: what an agent or a person said, with nothing to
 *   measure; shown as approximate and summed apart from the headline.
 */
export const questUsageSourceSchema = z.enum([
  "job",
  "measured",
  "self-reported",
]);

export type QuestUsageSource = Infer<typeof questUsageSourceSchema>;
