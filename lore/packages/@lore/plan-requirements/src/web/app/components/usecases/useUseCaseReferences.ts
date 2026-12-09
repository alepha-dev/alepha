import type { ElementRef, ElementReferenceSet } from "@lore/core/web";
import { useClient } from "alepha/react";

import type { UseCaseController } from "../../../../api/controllers/UseCaseController.ts";
import { useNumberedReferences } from "../references/useNumberedReferences.ts";

/**
 * The use cases an element body can reference (#E153), registered by `RequirementsShell` on core's
 * `ElementReferenceRegistry`: the rows the body names, and the picker's
 * list once an editor is focused, both from `getUseCaseRefs` (#Q4817).
 */
export const useUseCaseReferences = (
  element: ElementRef,
  content: string,
  picker: boolean,
): ElementReferenceSet => {
  const api = useClient<UseCaseController>();
  return useNumberedReferences({
    kind: "usecase",
    element,
    content,
    picker,
    fetch: (projectId, numbers) =>
      api.getUseCaseRefs({
        params: { projectId },
        query: numbers ? { numbers } : {},
      }),
  });
};
