import type { ElementReferenceSet, ElementRef } from "@lore/core/web";
import { useStore } from "alepha/react";
import { useMemo } from "react";

import { currentReleasesAtom } from "../../../atoms/currentReleasesAtom.ts";

/**
 * The releases an element body can reference, registered by `WorkShell` on
 * core's `ElementReferenceRegistry` (#E75, #Q2624). Every release, with its
 * number, tag and title, is already in the project layout's atom, so
 * `[[#R12]]` costs no request. Not offered by the picker.
 */
export const useReleaseReferences = (
  // Unread: the atom is the project's, whatever the element.
  _element: ElementRef,
  _content: string,
  _picker: boolean,
): ElementReferenceSet => {
  const [releases] = useStore(currentReleasesAtom);

  return useMemo(
    () => ({
      refs: (releases ?? []).map((r) => ({
        number: r.number,
        title: r.title,
        tag: r.tag,
      })),
      // The project layout fills the atom; until it has, a release is
      // loading, not missing.
      pending: releases === undefined,
    }),
    [releases],
  );
};
