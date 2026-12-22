import {
  canInProject,
  ComposerTrayRegistry,
  hasCapability,
  ProjectShellRegistry,
  ShellExtensionRegistry,
  UserCardActionRegistry,
} from "@lore/core/web";
import { $inject } from "alepha";
import { Bot, MessagesSquare } from "lucide-react";

import { botsAvailableAtom } from "../atoms/botsAvailableAtom.ts";
import { chatUnreadAtom } from "../atoms/chatUnreadAtom.ts";
import { useCardInputTray } from "../components/cards/useCardInputTray.tsx";
import ChatLiveFeed from "../components/ChatLiveFeed.tsx";
import ChatSidebar from "../components/ChatSidebar.tsx";
import UserCardDirectMessageAction from "../components/UserCardDirectMessageAction.tsx";

/**
 * Chat's part of the project shell (#E161, #Q5578): the Chat sidebar mode,
 * with the reader's unread count on its segment and `ChatSidebar` as its
 * sidebar body, plus the live feed mounted once at the layout's root so the
 * count keeps moving on any page (#Q3940).
 */
export class ChatShell {
  protected readonly shell = $inject(ProjectShellRegistry);
  protected readonly extensions = $inject(ShellExtensionRegistry);
  protected readonly userCardActions = $inject(UserCardActionRegistry);
  protected readonly trays = $inject(ComposerTrayRegistry);

  constructor() {
    // The input cards a bot asked the reader, docked above the composer,
    // before what the conversation is about (#Q5923).
    this.trays.register({
      key: "card-input",
      order: 0,
      useTray: useCardInputTray,
    });
    this.shell.registerMode({
      key: "chat",
      labelKey: "project.mode.chat",
      icon: MessagesSquare,
      order: 10,
      landingRoute: "projectChat",
      activeOn: (name) => name.startsWith("projectChat"),
      enabled: (project) =>
        hasCapability(project, "chat") && canInProject(project, "chat:read"),
      reads: [chatUnreadAtom],
      // Muted rooms are left out; `@` marks a count that mentions the reader.
      count: (context) => {
        const unread = context.get(chatUnreadAtom);
        if (!unread?.total) return undefined;
        return unread.mentions > 0 ? `@${unread.total}` : unread.total;
      },
      sidebar: ChatSidebar,
    });
    // The project's bots (#E170, dedicated Settings sidebar section since
    // #Q5612), listed to every member (`project:read`) while the project can
    // run a bot: an Agent host and an agent account (#Q5262). Chat on or
    // off: bots are not Chat's (#Q5697).
    this.shell.registerSettings({
      key: "bots",
      order: 80,
      labelKey: "project.settings.nav.bots",
      icon: Bot,
      tabs: [
        {
          route: "projectSettingsBots",
          // A bot's own page (#Q5863) keeps the Bots entry lit.
          alsoOn: ["projectSettingsBot"],
          labelKey: "project.settings.tab.bots",
          requires: "project:read",
          fullWidth: true,
          reads: [botsAvailableAtom],
          available: ({ get }, project) => {
            const bots = get(botsAvailableAtom);
            return !!bots?.available && bots.projectId === project?.id;
          },
        },
      ],
    });
    this.extensions.registerOverlay({
      key: "chat-live",
      component: ChatLiveFeed,
    });
    this.userCardActions.register({
      key: "direct-message",
      order: 10,
      component: UserCardDirectMessageAction,
    });
  }
}
