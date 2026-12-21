import type { TabBadgeOptions } from "alepha/react/head";

import { useInboxTabBadge } from "./useInboxTabBadge.ts";

export interface InboxTabBadgeProps extends Omit<TabBadgeOptions, "count"> {}

/**
 * The inbox's unread count on the browser tab, for as long as it is mounted.
 * Renders nothing. See {@link useInboxTabBadge}.
 */
export const InboxTabBadge = (props: InboxTabBadgeProps) => {
  useInboxTabBadge(props);
  return null;
};
