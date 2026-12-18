import { useAlepha, useClient } from "alepha/react";
import { useRouterState } from "alepha/react/router";
import { useEffect } from "react";

import type { ChatAgentController } from "../../../api/controllers/ChatAgentController.ts";
import { botsAvailableAtom } from "../atoms/botsAvailableAtom.ts";

export interface ChatLiveFeedBotsAvailabilityProps {
  projectId: number;
}

/**
 * Reads whether the project can run bots (#Q5262), for the Bots tab's
 * predicate under Settings > Members: once per project, and again on every
 * settings page, so a machine or an agent account added or removed in
 * Settings shows or hides the tab without a reload.
 */
const ChatLiveFeedBotsAvailability = (
  props: ChatLiveFeedBotsAvailabilityProps,
) => {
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

export default ChatLiveFeedBotsAvailability;
