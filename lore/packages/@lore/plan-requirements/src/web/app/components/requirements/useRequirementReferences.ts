import type { ElementRef, ElementReferenceSet } from "@lore/core/web";
import { useClient } from "alepha/react";

import type { RequirementController } from "../../../../api/controllers/RequirementController.ts";
import { useNumberedReferences } from "../references/useNumberedReferences.ts";

/**
 * The requirements an element body can reference (#E153), registered by `RequirementsShell` on core's
 * `ElementReferenceRegistry`: the rows the body names, and the picker's
 * list once an editor is focused, both from `getRequirementRefs` (#Q4817).
 */
export const useRequirementReferences = (
  element: ElementRef,
  content: string,
  picker: boolean,
): ElementReferenceSet => {
  const api = useClient<RequirementController>();
  return useNumberedReferences({
    kind: "requirement",
    element,
    content,
    picker,
    fetch: (projectId, numbers) =>
      api.getRequirementRefs({
        params: { projectId },
        query: numbers ? { numbers } : {},
      }),
  });
};
