import { $atom, z } from "alepha";

/**
 * Whether text folios open on their raw Markdown (⌘E), for a reader who
 * prefers it, remembered across folios and reloads (#Q5965).
 *
 * `persist: "cookie"` for `folioTextSizeAtom`'s reason: the folio route is
 * server-rendered, and a cookie is read while rendering.
 */
export const folioSourceAtom = $atom({
  name: "lor.folio.source",
  schema: z.object({
    on: z.boolean(),
  }),
  default: { on: false },
  persist: "cookie",
});
