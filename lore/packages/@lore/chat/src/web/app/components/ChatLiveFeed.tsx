import {
  canInProject,
  currentProjectAtom,
  hasCapability,
} from "@lore/core/web";
import { useStore } from "alepha/react";

import ChatLiveConnection from "./ChatLiveConnection.tsx";
import ChatLiveFeedBotsAvailability from "./ChatLiveFeedBotsAvailability.tsx";

/**
 * Chat's listener on the member's live feed, mounted once at the layout's
 * root (#E161, #Q3940, #E236): active inside a project with `chat` on and
 * `chat:read`, OR `prompts` on and `machine:read` (so `Job` Agent Sessions
 * stream live even when Chat is off). The socket itself is core's, open on
 * every signed-in page (#Q4759); this only decides what chat does with its
 * frames.
 */
const ChatLiveFeed = () => {
  const [project] = useStore(currentProjectAtom);
  const chatLive =
    !!project &&
    hasCapability(project, "chat") &&
    canInProject(project, "chat:read");
  const jobsLive =
    !!project &&
    hasCapability(project, "prompts") &&
    canInProject(project, "machine:read");
  if (!project || (!chatLive && !jobsLive)) {
    return null;
  }
  return (
    <>
      <ChatLiveConnection projectId={project.id} refreshUnread={chatLive} />
      {chatLive && <ChatLiveFeedBotsAvailability projectId={project.id} />}
    </>
  );
};

export default ChatLiveFeed;
