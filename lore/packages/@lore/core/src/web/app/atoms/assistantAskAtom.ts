import { $atom, z } from "alepha";

/**
 * How a page asks Lore's assistant something (#Q4845), without knowing the
 * module that draws it: the assistant says here whether it answers this
 * reader (`available`) and whether a turn is running or waits on the reader
 * (`busy`: a request would cut it short), and a page leaves a `request` its
 * panel sends, in a new conversation with Lore, then forgets.
 */
export const assistantAskAtom = $atom({
  name: "lore.assistant.ask",
  schema: z.object({
    available: z.boolean(),
    busy: z.boolean().optional(),
    request: z
      .object({
        id: z.string(),
        message: z.string(),
      })
      .optional(),
  }),
  default: { available: false },
});
