import type { ChatAssistantController } from "@lore/chat/api";
import type { BotUnavailable } from "@lore/chat/schemas";
import {
  canInProject,
  currentProjectAtom,
  hasCapability,
  sideRead,
} from "@lore/core/web";
import { useClient, useQuery, useStore } from "alepha/react";
import { useAuth } from "alepha/react/auth";
import { useState } from "react";

import { assistantStatusKey } from "./assistantStatusKey.ts";

/**
 * How often a page that says why no engine answers asks again.
 */
export const ENGINE_POLL: [number, "seconds"] = [15, "seconds"];

/**
 * Whether the assistant answers in the current project, for the signed-in
 * reader (`ChatAssistantController.getAssistantStatus`, #Q4898).
 *
 * Requires a member's `project:read` and a resolved host engine
 * (`BotEngine.of(projectId)`), not the `chat` capability: bots are not
 * Chat's (#Q5697). `enabled` is `false` while loading, signed out, outside a
 * project, or when the project has no host engine.
 *
 * `allowed` says whether THIS reader may talk to it (#Q4783): `false` for a
 * reader without `ai:chat`, whose button stays, off, saying why.
 *
 * `known` says whether there is an answer yet (#Q6836): `enabled` and the
 * others read `false` while it loads too, which is not a "no". A reader with
 * no right to ask has theirs at once.
 *
 * `unavailable` says why no engine answers, to a reader who may chat
 * (#Q6607): the Bots page lists Lore all the same, and says it.
 */
export const useAssistantStatus = (options?: {
  /**
   * Asks again while no engine answers: nothing says when one is back.
   */
  follow?: boolean;
}): {
  known: boolean;
  enabled: boolean;
  allowed: boolean;
  jobsEnabled: boolean;
  jobsAllowed: boolean;
  unavailable?: BotUnavailable;
} => {
  const auth = useAuth();
  const [project] = useStore(currentProjectAtom);
  const projectId = project?.id ?? 0;
  const botsOn = !!project && canInProject(project, "project:read");
  const promptsOn =
    !!project &&
    hasCapability(project, "prompts") &&
    canInProject(project, "machine:read");
  const status = useAssistantStatusQuery(
    projectId,
    !!auth.user && (botsOn || promptsOn),
    options?.follow === true,
  );
  const enabled = !!auth.user && botsOn && status.data?.enabled === true;
  const jobsEnabled =
    !!auth.user && promptsOn && status.data?.jobsEnabled === true;
  return {
    known: status.data !== undefined || (!!auth.user && !botsOn && !promptsOn),
    enabled,
    allowed: enabled && status.data?.allowed === true,
    jobsEnabled,
    jobsAllowed: jobsEnabled && status.data?.jobsAllowed === true,
    ...(!!auth.user && botsOn && status.data?.unavailable
      ? { unavailable: status.data.unavailable }
      : {}),
  };
};

/**
 * One `getAssistantStatus` read per project, shared by the button and panel.
 */
const useAssistantStatusQuery = (
  projectId: number,
  enabled: boolean,
  follow: boolean,
) => {
  const auth = useAuth();
  const api = useClient<ChatAssistantController>();
  const [down, setDown] = useState(false);
  const query = useQuery(
    {
      key: assistantStatusKey(projectId),
      staleTime: [2, "minutes"],
      runEvery: follow && down ? ENGINE_POLL : undefined,
      // A side read (#Q5153): the header's button mounts beside the page,
      // and in the page's batch it held the dashboard for 240 ms.
      handler: () =>
        api.getAssistantStatus({ params: { projectId } }, sideRead),
      enabled: enabled && projectId > 0,
      onError: () => {},
    },
    [api, auth.user?.id, projectId, enabled],
  );
  const isDown = Boolean(query.data?.unavailable);
  if (down !== isDown) setDown(isDown);
  return query;
};
