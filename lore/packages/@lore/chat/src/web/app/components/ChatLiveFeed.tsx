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
 * root (#E161, #Q3940): only inside a project with chat on that the reader
 * reads. The socket itself is core's, open on every signed-in page
 * (#Q4759); this only decides what chat does with its frames.
 */
const ChatLiveFeed = () => {
  const [project] = useStore(currentProjectAtom);
  const live =
    !!project &&
    hasCapability(project, "chat") &&
    canInProject(project, "chat:read");
  return live ? (
    <>
      <ChatLiveConnection projectId={project.id} />
      <ChatLiveFeedBotsAvailability projectId={project.id} />
    </>
  ) : null;
};

export default ChatLiveFeed;
