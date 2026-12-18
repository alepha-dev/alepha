import { useAuth } from "alepha/react/auth";

import MemberFeedSocket from "./MemberFeedSocket.tsx";

/**
 * The member's live feed (#Q4759), held once at the layout's root for a
 * signed-in member, whatever the page, the project and its capabilities: one
 * socket per tab that every package listens to through `useMemberFeed`.
 * Signed out, it opens none, and the server's render none either.
 */
const MemberFeedConnection = () => {
  const auth = useAuth();
  const userId = auth.user?.id;
  // In the browser only: a socket is no part of the server's render, whose
  // container holds no websocket client. Both sides draw nothing, so the
  // hydration matches.
  const browser = typeof window !== "undefined";
  return browser && userId ? <MemberFeedSocket userId={userId} /> : null;
};

export default MemberFeedConnection;
