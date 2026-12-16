import { $atom, type Infer, z } from "alepha";

import { lorePersonaSchema } from "../shared/lorePersonaSchema.ts";

/**
 * The login page's persona cards (#Q4600), published by the server at each
 * render from `LORE_PERSONAS` on a local build in `local` mode, and read by the
 * page in the browser. Empty in any other mode: the cards render nothing.
 */
export const lorePersonaCardsAtom = $atom({
  name: "alepha.lore.personas.cards",
  description:
    "The personas a local build shows on its login page: card fields only, never a key.",
  schema: z.object({
    // What a card shows and posts, nothing more: the e-mail and the
    // attributes are the server's, for the sign-in, never the page's.
    personas: z.array(
      lorePersonaSchema.pick({
        id: true,
        number: true,
        name: true,
        title: true,
        role: true,
        avatar: true,
      }),
    ),
  }),
  default: { personas: [] },
});

export type LorePersonaCards = Infer<typeof lorePersonaCardsAtom.schema>;

export type LorePersonaCard = LorePersonaCards["personas"][number];
