import { $atom, z } from "alepha";

/**
 * Whether the header's "+" menu is open (#Q5948): an atom because the app's
 * tab bar opens the same menu from another part of the tree.
 */
export const projectCreateMenuAtom = $atom({
  name: "lor.project.create.menu",
  schema: z.object({
    open: z.boolean(),
  }),
  default: { open: false },
});
