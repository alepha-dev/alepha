import { $atom, z } from "alepha";

/**
 * How this reader reads a diff (#E257): one column, or both sides beside
 * each other. A cookie, so it is drawn that way from its first server paint.
 */
export const codeDiffAtom = $atom({
  name: "lor.code.diff",
  schema: z.object({ split: z.boolean() }),
  default: { split: false },
  persist: "cookie",
});
