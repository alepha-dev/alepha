import { AuthLoginSlots } from "@alepha/ui/auth";
import { $module } from "alepha";

import { lorePersonaCardsAtom } from "./lorePersonaCardsAtom.ts";
import PersonaCards from "./PersonaCards.tsx";

export * from "./lorePersonaCardsAtom.ts";
export { default as PersonaCards } from "./PersonaCards.tsx";
export { PersonaAvatar, PersonaCardColors } from "./PersonaCards.tsx";

/**
 * The persona picker on a public demo copy's login page (#Q4600), browser
 * side: the select, reading what the server published.
 *
 * @module alepha.lore.personas.cards
 */
export const AlephaLorePersonaCards = $module({
  name: "alepha.lore.personas.cards",
  atoms: [lorePersonaCardsAtom],
  register(alepha) {
    alepha.inject(AuthLoginSlots).methods.push(PersonaCards);
  },
});
