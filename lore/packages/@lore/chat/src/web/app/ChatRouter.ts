import {
  $pageProject,
  $pageProjectSettings,
  canInProject,
  currentProjectAtom,
  hasCapability,
  RedirectPage,
} from "@lore/core/web";
import { $inject, Alepha, z } from "alepha";
import { Redirection } from "alepha/react/router";
import { NotFoundError } from "alepha/server";

import { botsAvailableAtom } from "./atoms/botsAvailableAtom.ts";

/**
 * Chat's pages (#E161). Each mounts under core's project layout with
 * `$pageProject`, so no router names another module's page.
 */
export class ChatRouter {
  alepha = $inject(Alepha);

  projectChat = $pageProject({
    name: "projectChat",
    path: "/chat",
    head: (_props, previous) => ({
      title: `${previous?.title ?? ""} › Chat`,
    }),
    lazy: () => import("./components/ChatPage.tsx"),
    loader: async () => this.gate(),
  });

  /**
   * One room, by its name: `/<project>/chat/<room>`, so a room can be
   * linked. The same page: it reads the name from the route.
   */
  projectChatRoom = $pageProject({
    name: "projectChatRoom",
    path: "/chat/:room",
    schema: { params: z.object({ room: z.text() }) },
    head: (_props, previous) => ({
      title: `${previous?.title ?? ""} › Chat`,
    }),
    lazy: () => import("./components/ChatPage.tsx"),
    loader: async () => this.gate(),
  });

  /**
   * Settings > Bots (#E170, #Q4199; moved to its own Settings section in
   * #Q5612): the project's bots. Bots are not Chat's (#Q5697): listed, Chat
   * on or off, while the project can run one, to every member
   * (`project:read`); writing them is `bot:manage`, which the page and the
   * server both check.
   */
  projectSettingsBots = $pageProjectSettings({
    name: "projectSettingsBots",
    path: "/bots",
    head: (_props, previous) => ({
      title: `${previous?.title ?? ""} › Bots`,
    }),
    lazy: () => import("./components/settings/BotsSettingsPage.tsx"),
    loader: async () => this.botsGate(),
  });

  /**
   * One bot's own page (#Q5863): its persona, tools and engine, configured
   * on a `ConfigLayout`. Built-ins by their handle (`/bots/lore`), the
   * project's own by id. Open to every rank that reads the project, even
   * while no machine can run a bot: a bot that exists stays configurable,
   * and the list's availability check would 404 a client-side navigation
   * to it. Saving, resetting and deleting are `bot:manage`'s, which the
   * page and the server both check.
   */
  projectSettingsBot = $pageProjectSettings({
    name: "projectSettingsBot",
    path: "/bots/:botId",
    schema: { params: z.object({ botId: z.text({ maxLength: 64 }) }) },
    head: (_props, previous) => ({
      title: `${previous?.title ?? ""} › Bots`,
    }),
    lazy: () => import("./components/settings/BotPage.tsx"),
    loader: async () => this.botsGate({ availability: false }),
  });

  /**
   * Legacy path under Members (#Q5262): kept for links people hold, landing
   * on Settings > Bots (#Q5612).
   */
  projectSettingsBotsUnderMembers = $pageProjectSettings({
    name: "projectSettingsBotsUnderMembers",
    path: "/members/bots",
    component: RedirectPage,
    // Annotated `Promise<void>` because it always throws.
    loader: async ({ url }): Promise<void> => {
      throw new Redirection({
        redirect: url.pathname.replace(/\/members\/bots\/?$/, "/bots"),
      });
    },
  });

  /**
   * Where the Bots tab was under Hosts (#Q4935): kept for the links people
   * hold, and landing on Settings > Bots (#Q5612).
   */
  projectSettingsBotsUnderHosts = $pageProjectSettings({
    name: "projectSettingsBotsUnderHosts",
    path: "/hosts/bots",
    component: RedirectPage,
    // Annotated `Promise<void>` because it always throws.
    loader: async ({ url }): Promise<void> => {
      throw new Redirection({
        redirect: url.pathname.replace(/\/hosts\/bots\/?$/, "/bots"),
      });
    },
  });

  /**
   * What Settings > Bots requires, as its nav entry does (#Q5697): the
   * project, a member's `project:read`, and, once known, a project that can
   * run bots (skipped by a bot's own page, `availability: false`). The
   * `chat` capability plays no part.
   */
  protected botsGate({ availability = true } = {}) {
    const project = this.alepha.store.get(currentProjectAtom);
    if (!project) {
      throw new NotFoundError("Project not found");
    }
    if (!canInProject(project, "project:read")) {
      throw new NotFoundError("Your rank does not open the bots here");
    }
    const bots = this.alepha.store.get(botsAvailableAtom);
    if (
      availability &&
      bots &&
      bots.projectId === project.id &&
      !bots.available
    ) {
      throw new NotFoundError("This project cannot run bots");
    }
    return {};
  }

  /**
   * What both chat pages require: the project, its chat capability, and a
   * rank that reads chat.
   */
  protected gate() {
    const project = this.alepha.store.get(currentProjectAtom);
    if (!project) {
      throw new NotFoundError("Project not found");
    }
    // 404, never 403: a page the reader may not open does not exist for
    // them, the same rule the other modules' pages follow.
    if (!hasCapability(project, "chat")) {
      throw new NotFoundError("Chat is not enabled for this project");
    }
    if (!canInProject(project, "chat:read")) {
      throw new NotFoundError("Your rank does not open chat here");
    }
    return {};
  }
}
