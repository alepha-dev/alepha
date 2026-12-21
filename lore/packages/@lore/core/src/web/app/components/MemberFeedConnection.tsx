import { inboxUnreadAtom } from "@alepha/ui/shell";
import { useStore } from "alepha/react";
import { useAuth } from "alepha/react/auth";
import { useEffect } from "react";

import InboxUnreadFeed from "./InboxUnreadFeed.tsx";
import MemberFeedSocket from "./MemberFeedSocket.tsx";

/**
 * The member's live feed (#Q4759), held once at the layout's root for a
 * signed-in member, whatever the page, the project and its capabilities: one
 * socket per tab that every package listens to through `useMemberFeed`.
 * Signed out, it opens none, and the server's render none either.
 *
 * Beside it, the inbox's live unread count and the tab badge (#Q5650): the
 * one owner of the badge, on every page, the bells opting out. Signed out,
 * the count is forgotten, so no tab keeps a stale badge.
 */
const MemberFeedConnection = () => {
  const auth = useAuth();
  const userId = auth.user?.id;
  const [unread, setUnread] = useStore(inboxUnreadAtom);
  useEffect(() => {
    if (!userId && unread.count !== undefined) {
      setUnread({});
    }
  }, [userId, unread.count]);
  // In the browser only: a socket is no part of the server's render, whose
  // container holds no websocket client. Both sides draw nothing, so the
  // hydration matches.
  const browser = typeof window !== "undefined";
  return browser && userId ? (
    <>
      <MemberFeedSocket userId={userId} />
      <InboxUnreadFeed />
    </>
  ) : null;
};

export default MemberFeedConnection;
