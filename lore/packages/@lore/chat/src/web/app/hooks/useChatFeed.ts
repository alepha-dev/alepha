import { MemberFeedHub, useMemberFeed } from "@lore/core/web";
import { useInject } from "alepha/react";
import { useCallback } from "react";

import {
  type ChatClientFrame,
  ChatFeedKind,
  type ChatServerFrame,
} from "../../../schemas/index.ts";

/**
 * The chat frames of the member's live feed (#E161, on core's feed since
 * #Q4759): the socket is the shell's, one per signed-in tab, and chat reads
 * the frames of kind `chat` from it.
 *
 * A frame is a hint. `onResync` runs on every reconnection, and on a first
 * connection that was slow to come, and the page refetches what it shows:
 * whatever was sent while no socket was open is read from the database, never
 * replayed.
 */
export const useChatFeed = (options: {
  onFrame: (frame: ChatServerFrame) => void;
  onResync: () => void;
}): { send: (frame: ChatClientFrame) => Promise<void> } => {
  const hub = useInject(MemberFeedHub);
  useMemberFeed<ChatServerFrame>(
    ChatFeedKind.CHAT,
    (frame) => options.onFrame(frame),
    () => options.onResync(),
  );
  const send = useCallback(
    async (frame: ChatClientFrame) => hub.send(ChatFeedKind.CHAT, frame),
    [hub],
  );
  return { send };
};
