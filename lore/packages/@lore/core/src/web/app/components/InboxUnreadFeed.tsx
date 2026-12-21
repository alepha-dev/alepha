import {
  InboxTabBadge,
  inboxUnreadAtom,
  useNotificationChime,
} from "@alepha/ui/shell";
import type { NotificationInboxController } from "alepha/api/notifications";
import { useClient, useInject, useQuery, useStore } from "alepha/react";
import { useRef } from "react";

import {
  INBOX_CHANGED,
  type InboxFeedFrame,
} from "../../../api/schemas/inboxFeedFrameSchema.ts";
import { useNotificationSound } from "../hooks/useNotificationSound.ts";
import { MemberFeedHub } from "../services/MemberFeedHub.ts";
import { DOCK_UNREAD_KEY } from "./project/useDockUnread.ts";
import { useMemberFeed } from "./shared/useMemberFeed.ts";

/**
 * The inbox's unread count, live on every signed-in page (#Q5650): the
 * root's single owner of the tab badge, and the listener that moves the bell,
 * the tab and the dock when the server says the inbox changed.
 *
 * - An `inbox.changed` frame carries the member's unread total, so the atom
 *   takes it as is, in a hidden tab too, with no request. The dock's per
 *   project badges and an open inbox list read again (deferred by the hub
 *   while the tab is hidden).
 * - A cold load on a page without a bell (`/new-project`, a host page) still
 *   reads the count once, through the same `["inbox-unread"]` query the bell
 *   uses, so the two share one request where both are mounted. A count a
 *   route loader already seeded is not read again.
 * - A frame marked `chime` (#Q5897, a message somebody asked to be told of
 *   once) plays the notification chime, once across the reader's tabs, and
 *   not at all while this browser's sound is off. Every other message is
 *   silent.
 * - A reconnection reads the count and the dock again: frames sent while
 *   the socket was down are never replayed.
 */
const InboxUnreadFeed = () => {
  const api = useClient<NotificationInboxController>();
  const hub = useInject(MemberFeedHub);
  const [unread, setUnread] = useStore(inboxUnreadAtom);
  const chime = useNotificationChime();
  const [sound] = useNotificationSound();
  const available = api.countInbox.can();

  const seeded = useRef(unread.count !== undefined);
  useQuery<number>(
    {
      key: ["inbox-unread"],
      enabled: available,
      refetchOnFocus: true,
      handler: async ({ signal }) => {
        if (seeded.current) {
          if (!signal.aborted) {
            seeded.current = false;
          }
          return unread.count ?? 0;
        }
        const result = await api.countInbox(
          { query: {} },
          { request: { signal } },
        );
        setUnread({ count: result.unread });
        return result.unread;
      },
      // The badge is a hint: a failed read leaves the count as it was, and
      // the next focus or frame sets it.
      onError: () => {},
    },
    [api, available],
  );

  useMemberFeed<InboxFeedFrame>(
    INBOX_CHANGED,
    (frame) => {
      setUnread({ count: frame.unreadCount });
      hub.refresh([DOCK_UNREAD_KEY]);
      hub.refresh(["inbox"]);
      if (frame.chime && sound) {
        void chime.play({
          dedupeKey: `inbox:${frame.template ?? ""}:${frame.href ?? ""}`,
        });
      }
    },
    () => {
      hub.refresh(["inbox-unread"]);
      hub.refresh([DOCK_UNREAD_KEY]);
    },
  );

  return available ? <InboxTabBadge /> : null;
};

export default InboxUnreadFeed;
