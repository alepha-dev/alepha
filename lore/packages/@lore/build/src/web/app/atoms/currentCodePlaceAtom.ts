import { $atom, z } from "alepha";

import { codeRevisionSchema } from "../../../api/schemas/codeRevisionSchema.ts";

/**
 * The file or the folder a Files page shows, set by its loader: the tree
 * beside the page outlives each page, and follows this.
 */
export const currentCodePlaceAtom = $atom({
  name: "lor.current.codePlace",
  schema: z
    .object({
      kind: z.enum(["tree", "blob"]),
      revision: codeRevisionSchema,
      path: z.string(),
    })
    .optional(),
});
