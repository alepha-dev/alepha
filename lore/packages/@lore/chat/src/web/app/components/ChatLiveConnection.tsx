import {
  DOCK_STATUS_KEY,
  DOCK_UNREAD_KEY,
  MemberFeedHub,
} from "@lore/core/web";
import { useInject } from "alepha/react";
import { useEffect, useRef } from "react";

import { useChatFeed } from "../hooks/useChatFeed.ts";
import { ChatFeedHub } from "../services/ChatFeedHub.ts";
import { ChatUnread } from "../services/ChatUnread.ts";

export interface ChatLiveConnectionProps {
  projectId: number;
}

/**
 * Every chat frame goes to the hub, and one of this project moves the
 * badge.
 */
const ChatLiveConnection = (props: ChatLiveConnectionProps) => {
  const hub = useInject(ChatFeedHub);
  const unread = useInject(ChatUnread);
  const memberFeed = useInject(MemberFeedHub);
  // A new message may be a mention of the reader, which lands in their inbox
  // a moment after the frame: the dock's badges read again then (#Q3981),
  // once for a burst of messages.
  const dockRefresh = useRef<ReturnType<typeof setTimeout> | undefined>(
    undefined,
  );
  useEffect(() => () => clearTimeout(dockRefresh.current), []);

  const feed = useChatFeed({
    onFrame: (frame) => {
      hub.publish(frame);
      if (frame.projectId === props.projectId && frame.type !== "typing") {
        unread.refresh(props.projectId);
      }
      if (frame.type === "message.created") {
        clearTimeout(dockRefresh.current);
        dockRefresh.current = setTimeout(() => {
          memberFeed.refresh([DOCK_UNREAD_KEY]);
          memberFeed.refresh([DOCK_STATUS_KEY]);
        }, 1500);
      }
    },
    onResync: () => {
      hub.resync();
      unread.refresh(props.projectId);
    },
  });

  useEffect(() => {
    hub.connect(feed.send);
    return () => hub.connect(undefined);
  }, [hub, feed.send]);

  return null;
};

export default ChatLiveConnection;
