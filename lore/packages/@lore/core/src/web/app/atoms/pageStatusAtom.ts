import { $atom, z } from "alepha";

/**
 * What the open page does now, ahead of its name in the browser tab (#Q6544):
 * `test 43%` while a job's session is open. The page that sets it clears it
 * when it leaves.
 */
export const pageStatusAtom = $atom({
  name: "lore.page.status",
  schema: z.string().optional(),
});
