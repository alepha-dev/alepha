import {
  canInProject,
  currentProjectAtom,
  DOCK_STATUS_KEY,
  DOCK_UNREAD_KEY,
  hasCapability,
  MemberFeedHub,
} from "@lore/core/web";
import { useAlepha, useClient, useInject, useStore } from "alepha/react";
import { useRouterState } from "alepha/react/router";
import { useEffect, useRef } from "react";

import type { ChatAgentController } from "../../../api/controllers/ChatAgentController.ts";
import { botsAvailableAtom } from "../atoms/botsAvailableAtom.ts";
import { useChatFeed } from "../hooks/useChatFeed.ts";
import { ChatFeedHub } from "../services/ChatFeedHub.ts";
import { ChatUnread } from "../services/ChatUnread.ts";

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
      <BotsAvailability projectId={project.id} />
    </>
  ) : null;
};

/**
 * Reads whether the project can run bots (#Q5262), for the Bots tab's
 * predicate under Settings > Members: once per project, and again on every
 * settings page, so a machine or an agent account added or removed in
 * Settings shows or hides the tab without a reload.
 */
const BotsAvailability = (props: { projectId: number }) => {
  const alepha = useAlepha();
  const api = useClient<ChatAgentController>();
  const route = useRouterState().name ?? "";
  const settingsPage = route.startsWith("projectSettings") ? route : "";
  useEffect(() => {
    let current = true;
    api
      .getBotsAvailability({ params: { projectId: props.projectId } })
      .then(({ available }) => {
        if (current) {
          alepha.store.set(botsAvailableAtom, {
            projectId: props.projectId,
            available,
          });
        }
      })
      .catch(() => {
        // The tab stays hidden: nothing to show without the answer.
      });
    return () => {
      current = false;
    };
  }, [alepha, api, props.projectId, settingsPage]);
  return null;
};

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

export default ChatLiveFeed;
