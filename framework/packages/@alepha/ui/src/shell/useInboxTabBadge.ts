import { useStore } from "alepha/react";
import { type TabBadgeOptions, useTabBadge } from "alepha/react/head";

import { inboxUnreadAtom } from "./inboxUnreadAtom.ts";

/**
 * Show the inbox's unread count ({@link inboxUnreadAtom}) on the browser tab:
 * a `(N) ` title prefix and a badged favicon, cleared when it drops to zero.
 *
 * `ButtonInbox` holds it by default. An app that wants the badge on pages
 * without the bell mounts `<InboxTabBadge />` once at its root and passes
 * `tabBadge={false}` to its bells, so there is one owner.
 */
export const useInboxTabBadge = (
  options?: Omit<TabBadgeOptions, "count">,
): void => {
  const [unread] = useStore(inboxUnreadAtom);
  useTabBadge(unread.count ?? 0, options);
};
