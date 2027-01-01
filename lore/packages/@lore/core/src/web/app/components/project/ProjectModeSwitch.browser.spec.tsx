import { SidebarProvider, TooltipProvider } from "@alepha/ui";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { $atom, Alepha, z } from "alepha";
import { AlephaLogger } from "alepha/logger";
import { AlephaContext, AlephaReact } from "alepha/react";
import { AlephaReactI18n, I18nProvider } from "alepha/react/i18n";
import { $page, AlephaReactRouter } from "alepha/react/router";
import { setupJsdomMocks } from "alepha/testing/react";
import { Bot, MessageSquare } from "lucide-react";
import { afterEach, beforeAll, describe, it } from "vitest";

import { projectFixture } from "../../../../testing/projectFixture.ts";
import { currentProjectAtom } from "../../atoms/currentProjectAtom.ts";
import { projectNavAtom } from "../../atoms/projectNavAtom.ts";
import {
  clearModeHistory,
  lastModePath,
  modeEntryPath,
  matchAllowedPath,
  rememberModePath,
} from "../../helpers/modeHistory.ts";
import { hasCapability } from "../../helpers/projectCapabilities.ts";
import { canInProject } from "../../helpers/projectRank.ts";
import {
  PROJECT_MODE_KEY,
  type ProjectModeContribution,
  ProjectShellRegistry,
  SETTINGS_MODE_KEY,
} from "../../registries/ProjectShellRegistry.ts";
import { I18n } from "../../services/I18n.ts";
import type { ProjectShellContext } from "./capabilityNav.ts";
import ProjectModeSwitch from "./ProjectModeSwitch.tsx";
import { nextProjectSidebarTransition } from "./projectSidebarTransition.ts";
import ProjectViewNavPublisher from "./ProjectViewNavPublisher.tsx";

const fakeChatUnreadAtom = $atom({
  name: "test.modeSwitch.chatUnread",
  schema: z.object({ count: z.number(), mentions: z.number() }),
  default: { count: 0, mentions: 0 },
});

const fakeAgentDotAtom = $atom({
  name: "test.modeSwitch.agentDot",
  schema: z.enum(["running", "waiting"]).optional(),
  default: undefined,
});

const fakeAgentAllowedAtom = $atom({
  name: "test.modeSwitch.agentAllowed",
  schema: z.boolean(),
  default: true,
});

class ModeRoutes {
  project = $page({
    name: "project",
    path: "/:projectSlug",
    component: () => null,
  });
  projectDashboard = $page({
    name: "projectDashboard",
    path: "/:projectSlug/dashboard",
    component: () => null,
  });
  projectChat = $page({
    name: "projectChat",
    path: "/:projectSlug/chat",
    component: () => null,
  });
  projectAgents = $page({
    name: "projectAgents",
    path: "/:projectSlug/sessions",
    component: () => null,
  });
}

const HREFS = {
  project: "/acme/quests",
  chat: "/acme/chat/general",
  agents: "/acme/sessions",
};

describe("Project sidebar modes (#Q5577)", () => {
  beforeAll(() => {
    setupJsdomMocks();
  });

  let alepha: Alepha | undefined;

  afterEach(async () => {
    cleanup();
    clearModeHistory();
    await alepha?.stop();
    alepha = undefined;
  });

  const boot = async (lang: "en" | "fr" = "en") => {
    alepha = Alepha.create()
      .with(AlephaLogger)
      .with(AlephaReact)
      .with(AlephaReactI18n)
      .with(AlephaReactRouter);
    alepha.inject(ModeRoutes);
    alepha.inject(I18n);
    const registry = alepha.inject(ProjectShellRegistry);
    registry.registerMode({
      key: "chat",
      labelKey: "project.mode.chat",
      icon: MessageSquare,
      order: 10,
      landingRoute: "projectChat",
      activeOn: (name) => name.startsWith("projectChat"),
      enabled: (project) =>
        hasCapability(project, "chat") && canInProject(project, "chat:read"),
      reads: [fakeChatUnreadAtom],
      count: (ctx) => {
        const unread = ctx.get(fakeChatUnreadAtom);
        if (!unread?.count) return undefined;
        return unread.mentions > 0 ? `@${unread.count}` : unread.count;
      },
    });
    registry.registerMode({
      key: "agents",
      labelKey: "project.mode.agents",
      icon: Bot,
      order: 20,
      landingRoute: "projectAgents",
      activeOn: (name) => name.startsWith("projectAgent"),
      enabled: (_project, ctx) => Boolean(ctx.get(fakeAgentAllowedAtom)),
      reads: [fakeAgentAllowedAtom, fakeAgentDotAtom],
      dot: (ctx) => ctx.get(fakeAgentDotAtom),
    });
    await alepha.start();
    await alepha.inject(I18nProvider).setLang(lang);
    return { alepha, registry };
  };

  const makeContext = (app: Alepha): ProjectShellContext => ({
    routeName: "projectDashboard",
    params: {},
    get: (atom) => app.store.get(atom),
  });

  it("derives the active mode from the route, matching Settings routes to Settings mode and unknown routes to Project", async ({
    expect,
  }) => {
    const { registry } = await boot();

    expect(registry.modeFor("projectDashboard").key).toBe(PROJECT_MODE_KEY);
    expect(registry.modeFor("projectSettings").key).toBe(SETTINGS_MODE_KEY);
    expect(registry.modeFor("projectSettingsBanner").key).toBe(
      SETTINGS_MODE_KEY,
    );
    expect(registry.modeFor("projectSettingsCapabilities").key).toBe(
      SETTINGS_MODE_KEY,
    );
    expect(registry.modeFor("projectSettingsMembers").key).toBe(
      SETTINGS_MODE_KEY,
    );
    expect(registry.modeFor("machineOverview").key).toBe(SETTINGS_MODE_KEY);
    expect(registry.modeFor("machineSettings").key).toBe(SETTINGS_MODE_KEY);
    expect(registry.modeFor("").key).toBe(PROJECT_MODE_KEY);
    expect(registry.modeFor("projectChat").key).toBe("chat");
    expect(registry.modeFor("projectChatRoom").key).toBe("chat");
    expect(registry.modeFor("projectAgents").key).toBe("agents");
    expect(registry.modeFor("projectAgentConversation").key).toBe("agents");
  });

  it("gates offered modes by capability, permission and atoms, and subscribes to mode reads", async ({
    expect,
  }) => {
    const { alepha: app, registry } = await boot();
    const ctx = makeContext(app);

    expect(registry.reads()).toContain(fakeChatUnreadAtom);
    expect(registry.reads()).toContain(fakeAgentDotAtom);
    expect(registry.reads()).toContain(fakeAgentAllowedAtom);

    const projectWithChat = {
      ...projectFixture({
        id: 1,
        slug: "acme",
        capabilities: ["chat"],
      }),
      permissions: ["project:read", "chat:read"],
    };
    expect(
      registry.offeredModes(projectWithChat, ctx).map((m) => m.key),
    ).toEqual(["project", "chat", "agents"]);

    const projectWithoutChatPerm = {
      ...projectFixture({
        id: 1,
        slug: "acme",
        capabilities: ["chat"],
      }),
      permissions: ["project:read"],
    };
    expect(
      registry.offeredModes(projectWithoutChatPerm, ctx).map((m) => m.key),
    ).toEqual(["project", "agents"]);

    app.store.set(fakeAgentAllowedAtom, false);
    expect(
      registry.offeredModes(projectWithoutChatPerm, ctx).map((m) => m.key),
    ).toEqual(["project"]);
  });

  it("stores and restores last visited paths per project and mode", ({
    expect,
  }) => {
    expect(lastModePath("acme", "project")).toBeUndefined();

    rememberModePath("acme", "project", "/acme/quests/42?tab=discussion");
    rememberModePath("acme", "chat", "/acme/chat/general");
    rememberModePath("acme", "settings", "/acme/settings/members");
    rememberModePath("beta", "project", "/beta/folios");

    expect(lastModePath("acme", "project")).toBe(
      "/acme/quests/42?tab=discussion",
    );
    expect(lastModePath("acme", "chat")).toBe("/acme/chat/general");
    expect(lastModePath("acme", "settings")).toBe("/acme/settings/members");
    expect(lastModePath("beta", "project")).toBe("/beta/folios");
    expect(lastModePath("beta", "chat")).toBeUndefined();
    expect(lastModePath("beta", "settings")).toBeUndefined();

    // A mode is entered where it was left, unless it always lands (#Q6855).
    rememberModePath("acme", "agents", "/acme/sessions/some-session");
    expect(modeEntryPath("acme", { key: "chat" }, "/acme/chat")).toBe(
      "/acme/chat/general",
    );
    expect(modeEntryPath("beta", { key: "chat" }, "/beta/chat")).toBe(
      "/beta/chat",
    );
    expect(
      modeEntryPath(
        "acme",
        { key: "agents", entersOnLanding: true },
        "/acme/sessions/new",
      ),
    ).toBe("/acme/sessions/new");
  });

  it("validates remembered paths against currently-offered prefixes so disabled capabilities fall back cleanly (#Q5603)", ({
    expect,
  }) => {
    expect(
      matchAllowedPath(
        "/acme/folios/12?dir=3",
        ["/acme/quests", "/acme/folios"],
        ["/acme"],
      ),
    ).toBe(true);
    expect(
      matchAllowedPath("/acme/folios/12?dir=3", ["/acme/quests"], ["/acme"]),
    ).toBe(false);
    expect(matchAllowedPath("/acme", ["/acme/quests"], ["/acme"])).toBe(true);
    expect(
      matchAllowedPath("/acme/quests-extra", ["/acme/quests"], ["/acme"]),
    ).toBe(false);
    expect(
      matchAllowedPath(
        "/acme/settings/prompts",
        ["/acme/settings/members"],
        ["/acme/settings"],
      ),
    ).toBe(false);
    expect(
      matchAllowedPath(
        "/acme/settings",
        ["/acme/settings/members"],
        ["/acme/settings"],
      ),
    ).toBe(true);
  });

  it("leaves every segment unselected while Settings mode is active and lets any segment leave Settings (#Q5603)", async ({
    expect,
  }) => {
    const { alepha: app, registry } = await boot();
    const project = {
      ...projectFixture({
        id: 1,
        slug: "acme",
        capabilities: ["chat"],
      }),
      permissions: ["project:read", "chat:read"],
    };
    const ctx = makeContext(app);
    const modes = registry.offeredModes(project, ctx);
    const selected: ProjectModeContribution[] = [];

    render(
      <AlephaContext.Provider value={app}>
        <TooltipProvider>
          <SidebarProvider>
            <ProjectModeSwitch
              modes={modes}
              activeMode={SETTINGS_MODE_KEY}
              context={ctx}
              hrefs={HREFS}
              onSelect={(mode) => selected.push(mode)}
            />
          </SidebarProvider>
        </TooltipProvider>
      </AlephaContext.Provider>,
    );

    const seg = screen.getByTestId("project-mode-switch");
    expect(seg.querySelector('[data-slot="segmented-thumb"]')).toBeNull();
    const radios = Array.from(
      seg.querySelectorAll<HTMLElement>('[data-slot="segmented-item"]'),
    );
    expect(radios).toHaveLength(3);
    for (const radio of radios) {
      expect(radio.getAttribute("aria-current")).toBeNull();
    }
    for (const key of ["project", "chat", "agents"]) {
      expect(
        screen
          .getByTestId(`project-mode-icon-${key}`)
          .getAttribute("aria-current"),
      ).toBeNull();
    }

    fireEvent.click(radios[0]!);
    fireEvent.click(radios[1]!);
    fireEvent.click(radios[2]!);
    expect(selected.map((m) => m.key)).toEqual(["project", "chat", "agents"]);
  });

  it("renders neutral ghost Segmented with primary count, activity dot, re-click guard, collapsed icons, and fr labels", async ({
    expect,
  }) => {
    const { alepha: app, registry } = await boot("fr");
    app.store.set(fakeChatUnreadAtom, { count: 12, mentions: 2 });
    app.store.set(fakeAgentDotAtom, "waiting");

    const project = {
      ...projectFixture({
        id: 1,
        slug: "acme",
        capabilities: ["chat"],
      }),
      permissions: ["project:read", "chat:read"],
    };
    const ctx = makeContext(app);
    const modes = registry.offeredModes(project, ctx);
    const selected: ProjectModeContribution[] = [];

    render(
      <AlephaContext.Provider value={app}>
        <TooltipProvider>
          <SidebarProvider>
            <ProjectModeSwitch
              modes={modes}
              activeMode="project"
              context={ctx}
              hrefs={HREFS}
              onSelect={(mode) => selected.push(mode)}
            />
          </SidebarProvider>
        </TooltipProvider>
      </AlephaContext.Provider>,
    );

    const seg = screen.getByTestId("project-mode-switch");
    expect(seg.getAttribute("data-tone")).toBe("neutral");
    expect(seg.getAttribute("data-variant")).toBe("ghost");

    // French label for Project ("Projet"), Chat count in primary colour, Bots waiting dot.
    const radios = Array.from(
      seg.querySelectorAll<HTMLElement>('[data-slot="segmented-item"]'),
    );
    expect(radios.map((r) => r.textContent)).toEqual([
      "Projet",
      "Chat@12",
      "Bots",
    ]);
    const countEl = seg.querySelector('[data-slot="segmented-count"]');
    expect(countEl?.className).toContain("text-primary");
    const dotEl = seg.querySelector('[data-slot="project-mode-dot"]');
    expect(dotEl?.getAttribute("data-state")).toBe("waiting");
    expect(dotEl?.className).toContain("bg-warning-text");
    const collapsed = screen
      .getByTestId("project-mode-icon-agents")
      .querySelector('[data-slot="project-mode-collapsed-dot"]');
    expect(collapsed?.className).toContain("bg-warning-text");

    // Re-clicking active segment is a no-op; clicking Chat selects it.
    fireEvent.click(radios[0]!);
    expect(selected).toHaveLength(0);
    fireEvent.click(radios[1]!);
    expect(selected.map((m) => m.key)).toEqual(["chat"]);

    // Collapsed icon buttons exist for all three modes and trigger selection.
    fireEvent.click(screen.getByTestId("project-mode-icon-agents"));
    expect(selected.map((m) => m.key)).toEqual(["chat", "agents"]);
  });

  it("makes every mode a link, so a modified or middle click opens it in a new tab (#Q5775)", async ({
    expect,
  }) => {
    const { alepha: app, registry } = await boot();
    const project = {
      ...projectFixture({
        id: 1,
        slug: "acme",
        capabilities: ["chat"],
      }),
      permissions: ["project:read", "chat:read"],
    };
    const ctx = makeContext(app);
    const modes = registry.offeredModes(project, ctx);
    const selected: ProjectModeContribution[] = [];

    render(
      <AlephaContext.Provider value={app}>
        <TooltipProvider>
          <SidebarProvider>
            <ProjectModeSwitch
              modes={modes}
              activeMode="project"
              context={ctx}
              hrefs={HREFS}
              onSelect={(mode) => selected.push(mode)}
            />
          </SidebarProvider>
        </TooltipProvider>
      </AlephaContext.Provider>,
    );

    const seg = screen.getByTestId("project-mode-switch");
    const segments = Array.from(
      seg.querySelectorAll<HTMLAnchorElement>('[data-slot="segmented-item"]'),
    );
    expect(segments.map((a) => a.tagName)).toEqual(["A", "A", "A"]);
    expect(segments.map((a) => a.getAttribute("href"))).toEqual([
      "/acme/quests",
      "/acme/chat/general",
      "/acme/sessions",
    ]);
    expect(segments[0]!.getAttribute("aria-current")).toBe("page");
    for (const key of ["project", "chat", "agents"] as const) {
      const icon = screen.getByTestId(`project-mode-icon-${key}`);
      expect(icon.tagName).toBe("A");
      expect(icon.getAttribute("href")).toBe(HREFS[key]);
    }
    expect(
      screen
        .getByTestId("project-mode-icon-project")
        .getAttribute("aria-current"),
    ).toBe("page");

    // Modified and middle clicks are the browser's: nothing is selected,
    // nothing is prevented.
    for (const target of [
      segments[1]!,
      screen.getByTestId("project-mode-icon-chat"),
    ]) {
      expect(fireEvent.click(target, { ctrlKey: true })).toBe(true);
      expect(fireEvent.click(target, { metaKey: true })).toBe(true);
      expect(fireEvent.click(target, { button: 1 })).toBe(true);
    }
    expect(selected).toHaveLength(0);

    // A plain click navigates in place through onSelect.
    expect(fireEvent.click(segments[2]!)).toBe(false);
    expect(fireEvent.click(screen.getByTestId("project-mode-icon-chat"))).toBe(
      false,
    );
    expect(selected.map((m) => m.key)).toEqual(["agents", "chat"]);

    // On a phone a mode swaps the sheet's nav: every mode link, segment and
    // rail icon, sits inside the sheet's keep-open marker (#Q5824).
    for (const link of [
      ...segments,
      ...(["project", "chat", "agents"] as const).map((key) =>
        screen.getByTestId(`project-mode-icon-${key}`),
      ),
    ]) {
      expect(link.closest("[data-sidebar-keep-open]")).not.toBeNull();
    }
  });

  it("hides the switch when only Project mode is offered", async ({
    expect,
  }) => {
    const { alepha: app, registry } = await boot();
    app.store.set(fakeAgentAllowedAtom, false);
    const project = {
      ...projectFixture({ id: 1, slug: "acme", capabilities: [] }),
      permissions: ["project:read"],
    };
    const ctx = makeContext(app);
    const modes = registry.offeredModes(project, ctx);

    render(
      <AlephaContext.Provider value={app}>
        <TooltipProvider>
          <SidebarProvider>
            <ProjectModeSwitch
              modes={modes}
              activeMode="project"
              context={ctx}
              hrefs={HREFS}
              onSelect={() => {}}
            />
          </SidebarProvider>
        </TooltipProvider>
      </AlephaContext.Provider>,
    );

    expect(screen.queryByTestId("project-mode-switch")).toBeNull();
    expect(screen.queryByTestId("project-mode-icons")).toBeNull();
  });

  it("publishes offered non-Project modes to the ⌘K palette via ProjectViewNavPublisher", async ({
    expect,
  }) => {
    const { alepha: app } = await boot();
    const project = {
      ...projectFixture({
        id: 1,
        slug: "acme",
        capabilities: ["chat"],
      }),
      permissions: ["project:read", "chat:read"],
    };
    app.store.set(currentProjectAtom, project);

    render(
      <AlephaContext.Provider value={app}>
        <ProjectViewNavPublisher
          nav={[
            {
              items: [{ label: "Dashboard", href: "/acme/dashboard" }],
            },
          ]}
        />
      </AlephaContext.Provider>,
    );

    const published = app.store.get(projectNavAtom) ?? [];
    expect(published).toEqual(
      expect.arrayContaining([
        { label: "Dashboard", href: "/acme/dashboard", kind: "page" },
        { label: "Chat", href: "/acme/chat", kind: "page" },
        { label: "Bots", href: "/acme/sessions", kind: "page" },
      ]),
    );
  });

  it("derives directional sidebar slide from mode order and suppresses motion on mount, intra-mode nav, leaving, and project switches (#Q5619)", ({
    expect,
  }) => {
    const initial = {
      projectId: 1,
      modeKey: PROJECT_MODE_KEY,
      modeOrder: 0,
      direction: undefined,
    };

    // Intra-mode navigation returns identical state reference (no slide).
    expect(
      nextProjectSidebarTransition(initial, {
        leaving: false,
        projectId: 1,
        modeKey: PROJECT_MODE_KEY,
        modeOrder: 0,
      }),
    ).toBe(initial);

    // Project (0) -> Chat (10) -> Agents (20) -> Settings (100): all forward.
    const toChat = nextProjectSidebarTransition(initial, {
      leaving: false,
      projectId: 1,
      modeKey: "chat",
      modeOrder: 10,
    });
    expect(toChat.direction).toBe("forward");

    const toAgents = nextProjectSidebarTransition(toChat, {
      leaving: false,
      projectId: 1,
      modeKey: "agents",
      modeOrder: 20,
    });
    expect(toAgents.direction).toBe("forward");

    const toSettings = nextProjectSidebarTransition(toAgents, {
      leaving: false,
      projectId: 1,
      modeKey: SETTINGS_MODE_KEY,
      modeOrder: 100,
    });
    expect(toSettings.direction).toBe("forward");

    // Settings (100) -> Project (0): backward.
    const backToProject = nextProjectSidebarTransition(toSettings, {
      leaving: false,
      projectId: 1,
      modeKey: PROJECT_MODE_KEY,
      modeOrder: 0,
    });
    expect(backToProject.direction).toBe("backward");

    // Leaving frame holds state without triggering a transition.
    expect(
      nextProjectSidebarTransition(toChat, {
        leaving: true,
        projectId: 1,
        modeKey: PROJECT_MODE_KEY,
        modeOrder: 0,
      }),
    ).toBe(toChat);

    // Switching projects resets direction to undefined (no slide).
    const nextProject = nextProjectSidebarTransition(toChat, {
      leaving: false,
      projectId: 2,
      modeKey: PROJECT_MODE_KEY,
      modeOrder: 0,
    });
    expect(nextProject).toEqual({
      projectId: 2,
      modeKey: PROJECT_MODE_KEY,
      modeOrder: 0,
      direction: undefined,
    });
  });
});
