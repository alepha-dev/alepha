import { $module, type Alepha } from "alepha";

import { AppI18n } from "../AppI18n.ts";
import {
  assistantActivityAtom,
  assistantOpenAtom,
  assistantStatusAtom,
} from "./assistantOpenAtom.ts";
import { AssistantProjectLoader } from "./AssistantProjectLoader.ts";
import { AssistantRouter } from "./AssistantRouter.ts";
import { LoreAssistantShell } from "./LoreAssistantShell.ts";

/**
 * Lore's in-app assistant, the browser half (#E120, #Q5579): the header
 * toggle, the floating dock, the Agents mode sidebar, and the `/sessions`
 * routes. Registered by BOTH entries, after `LoreCoreWeb`, since SSR and
 * hydration read the same shell registry.
 *
 * @module
 */
export const LoreAssistantWeb = $module({
  name: "lore.assistant.web",
  atoms: [assistantOpenAtom, assistantActivityAtom, assistantStatusAtom],
  register: (alepha: Alepha) => {
    alepha.inject(AppI18n);
    alepha.with(AssistantRouter);
    alepha.inject(LoreAssistantShell);
    alepha.inject(AssistantProjectLoader);
  },
});

export { AssistantRouter };
