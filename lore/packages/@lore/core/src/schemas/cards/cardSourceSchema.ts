import { type Infer, z } from "alepha";

/**
 * Where the numbers of a `stat`, `table` or `chart` block come from
 * (#E249): `{ tool }` names a Lore MCP tool the bot called in the turn that
 * shows the card, and `{ unverified }` labels data from outside Lore (shell
 * output, a CI timing), which the card shows marked as not verified by Lore.
 * Required on those three blocks: no source, no figures. `card_show`
 * refuses a `{ tool }` the bot did not call in the turn.
 *
 * Two plain objects in a union, never one object with two optional keys: a
 * model sends exactly one of them.
 */
export const cardSourceSchema = z.union([
  z.object({
    tool: z
      .text({ maxLength: 64 })
      .describe("A Lore MCP tool you called in this turn, e.g. quest_list."),
  }),
  z.object({
    unverified: z
      .text({ maxLength: 80 })
      .describe(
        "A short label of where data from outside Lore comes from, e.g. 'gh run list'.",
      ),
  }),
]);

export type CardSource = Infer<typeof cardSourceSchema>;
