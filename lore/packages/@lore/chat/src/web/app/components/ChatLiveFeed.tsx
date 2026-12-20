import {
  canInProject,
  currentProjectAtom,
  hasCapability,
} from "@lore/core/web";
import { useStore } from "alepha/react";
import { useAuth } from "alepha/react/auth";

import ChatChimeListener from "./ChatChimeListener.tsx";
import ChatLiveConnection from "./ChatLiveConnection.tsx";
import ChatLiveFeedBotsAvailability from "./ChatLiveFeedBotsAvailability.tsx";

/**
 * Chat's listener on the member's live feed, mounted once at the layout's
 * root (#E161, #Q3940, #E236, #Q5697): active inside any project the reader
 * is a member of, since personal bot conversations stream with Chat off and
 * `Job` Agent Sessions with `prompts` and `machine:read`. Room unreads are
 * refreshed only with `chat` on and `chat:read`. The socket itself is core's,
 * open on every signed-in page (#Q4759); this only decides what chat does
 * with its frames.
 *
 * The chime (#Q5651) listens on every signed-in page, in a project or not:
 * a direct message or a mention is meant for the reader wherever they are.
 */
const ChatLiveFeed = () => {
  const auth = useAuth();
  const userId = auth.user?.id;
  // In the browser only, like the socket it listens to.
  const browser = typeof window !== "undefined";
  const listener =
    browser && userId ? <ChatChimeListener userId={userId} /> : null;
  const [project] = useStore(currentProjectAtom);
  if (!project || !canInProject(project, "project:read")) {
    return listener;
  }
  const chatLive =
    hasCapability(project, "chat") && canInProject(project, "chat:read");
  return (
    <>
      {listener}
      <ChatLiveConnection projectId={project.id} refreshUnread={chatLive} />
      <ChatLiveFeedBotsAvailability projectId={project.id} />
    </>
  );
};

export default ChatLiveFeed;
