import type { ChatAssistantController } from "@lore/chat/api";
import {
  canInProject,
  currentProjectAtom,
  hasCapability,
  sideRead,
} from "@lore/core/web";
import { useClient, useQuery, useStore } from "alepha/react";
import { useAuth } from "alepha/react/auth";

/**
 * Whether the assistant answers in the current project, for the signed-in
 * reader (`ChatAssistantController.getAssistantStatus`, #Q4898).
 *
 * Requires the `chat` capability on the project (review Q5 option C) and a
 * resolved host engine (`ChatAgentEngine.of(projectId)`). `enabled` is `false`
 * while loading, signed out, outside a project, with `chat` off, or when the
 * project has no host engine.
 *
 * `allowed` says whether THIS reader may talk to it (#Q4783): `false` for a
 * reader without `ai:chat`, whose button stays, off, saying why.
 */
export const useAssistantStatus = (): {
  enabled: boolean;
  allowed: boolean;
  jobsEnabled: boolean;
  jobsAllowed: boolean;
} => {
  const auth = useAuth();
  const [project] = useStore(currentProjectAtom);
  const projectId = project?.id ?? 0;
  const chatOn =
    !!project &&
    hasCapability(project, "chat") &&
    canInProject(project, "chat:read");
  const promptsOn =
    !!project &&
    hasCapability(project, "prompts") &&
    canInProject(project, "machine:read");
  const status = useAssistantStatusQuery(
    projectId,
    !!auth.user && (chatOn || promptsOn),
  );
  const enabled = !!auth.user && chatOn && status.data?.enabled === true;
  const jobsEnabled =
    !!auth.user && promptsOn && status.data?.jobsEnabled === true;
  return {
    enabled,
    allowed: enabled && status.data?.allowed === true,
    jobsEnabled,
    jobsAllowed: jobsEnabled && status.data?.jobsAllowed === true,
  };
};

/**
 * One `getAssistantStatus` read per project, shared by the button and panel.
 */
const useAssistantStatusQuery = (projectId: number, enabled: boolean) => {
  const auth = useAuth();
  const api = useClient<ChatAssistantController>();
  return useQuery(
    {
      key: ["chat-assistant-status", projectId],
      staleTime: [2, "minutes"],
      // A side read (#Q5153): the header's button mounts beside the page,
      // and in the page's batch it held the dashboard for 240 ms.
      handler: () =>
        api.getAssistantStatus({ params: { projectId } }, sideRead),
      enabled: enabled && projectId > 0,
      onError: () => {},
    },
    [api, auth.user?.id, projectId, enabled],
  );
};
