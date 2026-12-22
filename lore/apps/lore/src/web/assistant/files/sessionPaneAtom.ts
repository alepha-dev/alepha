import { $atom, z } from "alepha";

/**
 * How wide this reader keeps the pane that shows a session's file (#Q6154),
 * in pixels. A cookie, so the page is drawn that way from its first server
 * paint.
 */
export const sessionPaneAtom = $atom({
  name: "lor.agents.filePane",
  schema: z.object({ width: z.integer().optional() }),
  default: {},
  persist: "cookie",
});
