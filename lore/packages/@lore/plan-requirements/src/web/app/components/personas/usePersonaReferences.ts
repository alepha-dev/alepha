import type { ElementRef, ElementReferenceSet } from "@lore/core/web";
import { useClient } from "alepha/react";

import type { PersonaController } from "../../../../api/controllers/PersonaController.ts";
import { useNumberedReferences } from "../references/useNumberedReferences.ts";

/**
 * The personas an element body can reference (#E153), registered by `RequirementsShell` on core's
 * `ElementReferenceRegistry`: the rows the body names, and the picker's
 * list once an editor is focused, both from `getPersonaRefs` (#Q4817).
 */
export const usePersonaReferences = (
  element: ElementRef,
  content: string,
  picker: boolean,
): ElementReferenceSet => {
  const api = useClient<PersonaController>();
  return useNumberedReferences({
    kind: "persona",
    element,
    content,
    picker,
    fetch: (projectId, numbers) =>
      api.getPersonaRefs({
        params: { projectId },
        query: numbers ? { numbers } : {},
      }),
  });
};
