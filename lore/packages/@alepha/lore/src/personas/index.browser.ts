import { $module } from "alepha";

export * from "./shared/index.ts";

/**
 * Persona sign-in, browser side (#E186): the shared schemas only. The route
 * and the sign-in are the server's.
 *
 * @module alepha.lore.personas
 */
export const AlephaLorePersonas = $module({
  name: "alepha.lore.personas",
});
