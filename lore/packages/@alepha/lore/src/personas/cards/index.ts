import { AuthLoginSlots } from "@alepha/ui/auth";
import { $module } from "alepha";

import { AlephaLorePersonas } from "../index.ts";
import { lorePersonaCardsAtom } from "./lorePersonaCardsAtom.ts";
import PersonaCards from "./PersonaCards.tsx";
import { PersonaCardsPublisher } from "./PersonaCardsPublisher.ts";

export * from "./lorePersonaCardsAtom.ts";
export { default as PersonaCards } from "./PersonaCards.tsx";
export { PersonaAvatar, PersonaCardColors } from "./PersonaCards.tsx";
export * from "./PersonaCardsPublisher.ts";

/**
 * The persona picker on the login page of a local build (#Q4600, #Q5259): one
 * select of the personas of `LORE_PERSONAS`, under the sign-in form of
 * `@alepha/ui/auth`.
 * Imports `@alepha/ui`, which is why it is a subpath of its own: an app that
 * only reports through the sigil, or signs personas in with no login page of
 * `@alepha/ui`, installs nothing more.
 *
 * @module alepha.lore.personas.cards
 */
export const AlephaLorePersonaCards = $module({
  name: "alepha.lore.personas.cards",
  imports: [AlephaLorePersonas],
  atoms: [lorePersonaCardsAtom],
  services: [PersonaCardsPublisher],
  register(alepha) {
    alepha.inject(AuthLoginSlots).methods.push(PersonaCards);
  },
});
