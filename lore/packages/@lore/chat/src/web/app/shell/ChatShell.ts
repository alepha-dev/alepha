import {
  canInProject,
  hasCapability,
  ProjectShellRegistry,
  ShellExtensionRegistry,
} from "@lore/core/web";
import { $inject } from "alepha";
import { MessagesSquare } from "lucide-react";

import { botsAvailableAtom } from "../atoms/botsAvailableAtom.ts";
import { chatUnreadAtom } from "../atoms/chatUnreadAtom.ts";
import ChatLiveFeed from "../components/ChatLiveFeed.tsx";
import ChatSidebar from "../components/ChatSidebar.tsx";

/**
 * Chat's part of the project shell (#E161, #Q5578): the Chat sidebar mode,
 * with the reader's unread count on its segment and `ChatSidebar` as its
 * sidebar body, plus the live feed mounted once at the layout's root so the
 * count keeps moving on any page (#Q3940).
 */
export class ChatShell {
  protected readonly shell = $inject(ProjectShellRegistry);
  protected readonly extensions = $inject(ShellExtensionRegistry);

  constructor() {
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
    // The project's bots (#E170) under Settings > Members, as #Q4260 had
    // them before #Q4935 moved them to Hosts, while chat is on and the
    // project can run one: a machine and an agent account (#Q5262).
    this.shell.registerSettingsTab("members", {
      route: "projectSettingsBots",
      labelKey: "project.settings.tab.bots",
      capability: "chat",
      requires: "chat:read",
      fullWidth: true,
      reads: [botsAvailableAtom],
      available: ({ get }, project) => {
        const bots = get(botsAvailableAtom);
        return !!bots?.available && bots.projectId === project?.id;
      },
    });
    this.extensions.registerOverlay({
      key: "chat-live",
      component: ChatLiveFeed,
    });
  }
}
