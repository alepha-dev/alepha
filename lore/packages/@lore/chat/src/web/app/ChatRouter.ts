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
   * Settings > Members > Bots (#E170, #Q4199; under Hosts from #Q4935, back
   * under Members since #Q5262): the project's bots. Listed while chat is on
   * and the project can run one, to every rank that reads chat; writing
   * them is `chat:agent`, which the page and the server both check.
   */
  projectSettingsBots = $pageProjectSettings({
    name: "projectSettingsBots",
    path: "/members/bots",
    head: (_props, previous) => ({
      title: `${previous?.title ?? ""} › Bots`,
    }),
    lazy: () => import("./components/settings/BotsSettingsPage.tsx"),
  });

  /**
   * Where the Bots tab was under Hosts (#Q4935): kept for the links people
   * hold, and landing on its place under Members (#Q5262).
   */
  projectSettingsBotsUnderHosts = $pageProjectSettings({
    name: "projectSettingsBotsUnderHosts",
    path: "/hosts/bots",
    component: RedirectPage,
    // Annotated `Promise<void>` because it always throws.
    loader: async ({ url }): Promise<void> => {
      throw new Redirection({
        redirect: url.pathname.replace(/\/hosts\/bots\/?$/, "/members/bots"),
      });
    },
  });

  /**
   * What both pages require: the project, its chat capability, and a rank
   * that reads chat.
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
