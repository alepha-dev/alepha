import { $module, type Alepha } from "alepha";

import { AppI18n } from "../AppI18n.ts";
import {
  assistantActivityAtom,
  assistantOpenAtom,
} from "./assistantOpenAtom.ts";
import { LoreAssistantShell } from "./LoreAssistantShell.ts";

/**
 * Lore's in-app assistant, the browser half (#E120): the header toggle and
 * the dock. Registered by BOTH entries, after `LoreCoreWeb`, since SSR and
 * hydration read the same shell registry.
 *
 * @module
 */
export const LoreAssistantWeb = $module({
  name: "lore.assistant.web",
  atoms: [assistantOpenAtom, assistantActivityAtom],
  register: (alepha: Alepha) => {
    alepha.inject(AppI18n);
    alepha.inject(LoreAssistantShell);
  },
});
