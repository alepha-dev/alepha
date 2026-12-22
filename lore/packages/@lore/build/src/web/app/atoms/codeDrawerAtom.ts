import { $atom, z } from "alepha";

/**
 * On a screen too narrow for three columns, the pane drawn over the file:
 * one at a time, closed on arrival, and never remembered.
 */
export const codeDrawerAtom = $atom({
  name: "lor.code.drawer",
  schema: z.object({
    open: z.enum(["tree", "details"]).optional(),
  }),
  default: {},
});
