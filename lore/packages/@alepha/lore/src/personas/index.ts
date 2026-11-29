import { $module } from "alepha";

import { LorePersonaController } from "./server/LorePersonaController.ts";
import { PersonaSignInService } from "./server/PersonaSignInService.ts";
import { PersonaTicketCodec } from "./shared/PersonaTicketCodec.ts";

export * from "./server/LorePersonaController.ts";
export * from "./server/PersonaSignInService.ts";
export * from "./shared/index.ts";

/**
 * Persona sign-in for an Alepha app deployed by Lore (#E186).
 *
 * The app declares its roles (`$realm`, `alepha/api/users`); Lore declares
 * its personas, and switches sign-in on per copy by writing
 * `LORE_PERSONA_KEY` and `LORE_PERSONA_MODE` into the copy's environment.
 * With neither, the persona route answers 404 and nothing else changes.
 *
 * Per-app setup goes in the `lore:persona:signIn:before` hook, which runs
 * once the persona's account exists and before its session opens.
 *
 * @module alepha.lore.personas
 */
export const AlephaLorePersonas = $module({
  name: "alepha.lore.personas",
  services: [PersonaTicketCodec, PersonaSignInService, LorePersonaController],
});
