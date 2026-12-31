import type { ChatAssistantController } from "@lore/chat/api";
import type { AssistantSessionResource } from "@lore/chat/schemas";
import {
  $pageProject,
  canInProject,
  currentProjectAtom,
  hasCapability,
  RedirectPage,
} from "@lore/core/web";
import { $inject, Alepha, z } from "alepha";
import { $page, Redirection } from "alepha/react/router";
import { HttpError, NotFoundError } from "alepha/server";
import { $client } from "alepha/server/links";

import { assistantStatusAtom } from "./assistantOpenAtom.ts";

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface AgentsRouteLoaderData {
  session?: AssistantSessionResource;
}

/**
 * Bots mode routes (#Q5579, #Q6705): `/<project>/sessions`,
 * `/<project>/sessions/new`, and `/<project>/sessions/:conversationId`.
 * Replaces the #E223 harness dialog with dedicated URLs under the project
 * shell.
 */
export class AssistantRouter {
  protected readonly alepha = $inject(Alepha);
  protected readonly assistantApi = $client<ChatAssistantController>();

  /**
   * Draws every page below, so moving between them keeps the open
   * conversation mounted.
   */
  agentsLayout = $pageProject({
    path: "/sessions",
    lazy: () => import("./AgentsLayout.tsx"),
  });

  projectAgents = $page({
    parent: this.agentsLayout,
    name: "projectAgents",
    path: "/",
    head: (_props, previous) => ({
      title: `${previous?.title ?? ""} › Agents`,
    }),
    component: () => null,
    loader: async (): Promise<AgentsRouteLoaderData> => this.gate(),
  });

  projectAgentNew = $page({
    parent: this.agentsLayout,
    name: "projectAgentNew",
    path: "/new",
    head: (_props, previous) => ({
      title: `${previous?.title ?? ""} › Agents`,
    }),
    component: () => null,
    loader: async (): Promise<AgentsRouteLoaderData> => this.gate(),
  });

  projectAgentConversation = $page({
    parent: this.agentsLayout,
    name: "projectAgentConversation",
    path: "/:conversationId",
    schema: { params: z.object({ conversationId: z.text() }) },
    head: (_props, previous) => ({
      title: `${previous?.title ?? ""} › Agents`,
    }),
    component: () => null,
    loader: async ({ params }): Promise<AgentsRouteLoaderData> =>
      this.gate(params.conversationId),
  });

  /**
   * The sessions' old path (#Q6705), its `/new` and `/:conversationId`
   * included: kept for the links emails, notifications and installed CLIs
   * carry, with their query (`?land=`).
   */
  projectAgentsLegacy = $pageProject({
    name: "projectAgentsLegacy",
    path: "/agents/*",
    component: RedirectPage,
    // Annotated `Promise<void>` because it always throws.
    loader: async ({ url }): Promise<void> => {
      throw new Redirection({
        redirect:
          url.pathname.replace(/^(\/[^/]+)\/agents(?=\/|$)/, "$1/sessions") +
          url.search,
      });
    },
  });

  protected async gate(
    conversationId?: string,
  ): Promise<AgentsRouteLoaderData> {
    const project = this.alepha.store.get(currentProjectAtom);
    if (!project) {
      throw new NotFoundError("Project not found");
    }
    const botsOn = canInProject(project, "project:read");
    const promptsOn =
      hasCapability(project, "prompts") &&
      canInProject(project, "machine:read");
    if (!botsOn && !promptsOn) {
      throw new NotFoundError("Agents is not enabled for this project");
    }

    // Reuse the cached project assistant status when already verified for this
    // project so switching between conversations avoids a redundant sequential
    // `getAssistantStatus` round-trip before `getAssistantSession` (#Q5667).
    const cachedStatus = this.alepha.store.get(assistantStatusAtom);
    const cachedUsable =
      cachedStatus?.projectId === project.id &&
      ((botsOn && cachedStatus.enabled && cachedStatus.allowed) ||
        (promptsOn &&
          Boolean(cachedStatus.jobsEnabled) &&
          Boolean(cachedStatus.jobsAllowed)));
    if (!cachedUsable) {
      const status = await this.assistantApi.getAssistantStatus({
        params: { projectId: project.id },
      });
      this.alepha.store.set(assistantStatusAtom, {
        projectId: project.id,
        enabled: status.enabled,
        allowed: status.allowed,
        jobsEnabled: Boolean(status.jobsEnabled),
        jobsAllowed: Boolean(status.jobsAllowed),
      });
      const chatAllowed = botsOn && status.enabled && status.allowed;
      const jobsAllowed =
        promptsOn && Boolean(status.jobsEnabled) && Boolean(status.jobsAllowed);
      if (!chatAllowed && !jobsAllowed) {
        throw new NotFoundError("Agents is not available for this project");
      }
    }

    if (conversationId !== undefined) {
      if (!UUID_RE.test(conversationId)) {
        throw new NotFoundError("Conversation not found");
      }
      try {
        const session = await this.assistantApi.getAssistantSession({
          params: { projectId: project.id },
          query: { roomId: conversationId },
        });
        return { session };
      } catch (err) {
        if (err instanceof NotFoundError) throw err;
        if (err instanceof HttpError && err.status === 404) {
          throw new NotFoundError("Conversation not found");
        }
        throw err;
      }
    }

    return {};
  }
}
