import { useAlepha } from "alepha/react";
import { useEffect, useRef } from "react";

import type { TabBadgeOptions } from "../interfaces/TabBadge.ts";
import { BrowserHeadProvider } from "../providers/BrowserHeadProvider.ts";

/**
 * Show an unread count on the browser tab while the component is mounted.
 *
 * The title gets a `(N) ` prefix and the favicon a badge.
 *
 * Each component holding the hook is an owner of its own; the most recently
 * registered owner is shown, and unmounting one hands the tab back to the
 * previous. `enabled: false` registers nothing, so an opted-out caller never
 * hides another owner's badge. A count of `0` or `undefined` shows nothing.
 *
 * Without `AlephaReactHead` registered, and on the server, it does nothing.
 *
 * ```tsx
 * const Unread = (props: UnreadProps) => {
 *   useTabBadge(props.count, { faviconMode: "dot" });
 *   return null;
 * };
 * ```
 */
export const useTabBadge = (
  count: number | undefined,
  options?: Omit<TabBadgeOptions, "count">,
): void => {
  const alepha = useAlepha();
  const owner = useRef<symbol>(undefined);
  if (!owner.current) {
    owner.current = Symbol("tab-badge");
  }

  // Never on the server, and never from a started container that did not
  // register the provider: it is locked, and injecting would throw.
  const resolve = (): BrowserHeadProvider | undefined =>
    !alepha.isBrowser() ||
    (alepha.isStarted() && !alepha.has(BrowserHeadProvider))
      ? undefined
      : alepha.inject(BrowserHeadProvider);

  const enabled = options?.enabled !== false;
  const faviconMode = options?.faviconMode;
  const color = options?.color;
  const formatTitle = options?.formatTitle;

  useEffect(() => {
    const head = resolve();
    if (!head || !owner.current) {
      return;
    }
    if (!enabled) {
      head.clearTabBadge(owner.current);
      return;
    }
    head.setTabBadge({ count, faviconMode, color, formatTitle }, owner.current);
  }, [count, enabled, faviconMode, color, formatTitle]);

  useEffect(
    () => () => {
      if (owner.current) {
        resolve()?.clearTabBadge(owner.current);
      }
    },
    [],
  );
};
