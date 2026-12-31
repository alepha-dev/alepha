import { useAlepha } from "alepha/react";
import { useEffect } from "react";

import { pageCrumbAtom } from "../../atoms/pageCrumbAtom.ts";

/**
 * Name the open page's own crumb, the last step of its trail (#Q3408), from
 * what the page itself has read. `undefined` while it loads draws no leaf.
 * The breadcrumb and the document title both follow, through `ProjectTrail`.
 * `onPage`: the page's own bar shows it too, so a phone's header leaves it out.
 * `title`: what the document title says instead, for a leaf the breadcrumb
 * shortens.
 */
export const usePageCrumb = (
  routeName: string,
  label: string | undefined,
  options?: { onPage?: boolean; title?: string },
) => {
  const onPage = options?.onPage;
  const title = options?.title;
  const alepha = useAlepha();
  useEffect(() => {
    if (!label) return;
    alepha.store.set(pageCrumbAtom, { routeName, label, title, onPage });
    return () => {
      // Only our own: the next page may already have written its leaf.
      const current = alepha.store.get(pageCrumbAtom);
      if (current?.routeName === routeName && current.label === label) {
        alepha.store.set(pageCrumbAtom, undefined);
      }
    };
  }, [alepha, routeName, label, title, onPage]);
};
