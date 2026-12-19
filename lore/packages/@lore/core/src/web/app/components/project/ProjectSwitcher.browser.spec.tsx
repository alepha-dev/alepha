import { SidebarProvider, TooltipProvider } from "@alepha/ui";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Alepha } from "alepha";
import { AlephaDateTime } from "alepha/datetime";
import { AlephaLogger } from "alepha/logger";
import { AlephaContext, AlephaReact } from "alepha/react";
import { AlephaReactI18n, I18nProvider } from "alepha/react/i18n";
import { $page, AlephaReactRouter } from "alepha/react/router";
import { LinkProvider } from "alepha/server/links";
import { setupJsdomMocks } from "alepha/testing/react";
import { afterEach, beforeAll, describe, it } from "vitest";

import { projectFixture } from "../../../../testing/projectFixture.ts";
import { virtualClientFake } from "../../../../testing/virtualClientFake.ts";
import { currentProjectAtom } from "../../atoms/currentProjectAtom.ts";
import { userDockAtom } from "../../atoms/userDockAtom.ts";
import { userProjectsAtom } from "../../atoms/userProjectsAtom.ts";
import { I18n } from "../../services/I18n.ts";
import ProjectSwitcher from "./ProjectSwitcher.tsx";

class FakeLinkProvider extends LinkProvider {
  // matches the real client's own loose virtual-action shape
  override client(): any {
    return virtualClientFake({});
  }
}

class Routes {
  home = $page({ name: "home", path: "/", component: () => null });
  project = $page({
    name: "project",
    path: "/:projectSlug",
    component: () => null,
  });
  projectSettingsBanner = $page({
    name: "projectSettingsBanner",
    path: "/:projectSlug/settings",
    component: () => null,
  });
  projectCreate = $page({
    name: "projectCreate",
    path: "/new-project",
    component: () => null,
  });
}

const row = (id: number, title: string, archivedAt?: string) => ({
  ...projectFixture({ id, title, slug: title.toLowerCase() }),
  areaCount: 0,
  openQuestCount: 0,
  owner: true,
  lastActivityAt: "2026-01-01T00:00:00.000Z",
  archivedAt,
});

/**
 * The switcher leaves archived projects out (#Q2601), except the one being
 * looked at, which keeps its checkmark.
 */
describe("ProjectSwitcher", () => {
  beforeAll(() => {
    setupJsdomMocks();
  });

  let alepha: Alepha | undefined;

  afterEach(async () => {
    cleanup();
    await alepha?.stop();
    alepha = undefined;
  });

  /**
   * The menu is the phone's header (#Q3374): `useIsMobile` reads
   * `matchMedia`, which the jsdom mock answers `false`, so the phone is set
   * here by hand.
   */
  const setMobile = (mobile: boolean) => {
    window.matchMedia = (query: string) =>
      ({
        matches: mobile,
        media: query,
        onchange: null,
        addListener: () => {},
        removeListener: () => {},
        addEventListener: () => {},
        removeEventListener: () => {},
        dispatchEvent: () => false,
      }) as MediaQueryList;
  };

  const mount = async (
    currentId: number,
    mobile: boolean,
    dock: number[] = [],
    options: {
      subtitle?: React.ReactNode;
      modeSwitch?: React.ReactNode;
      settingsActive?: boolean;
      onOpenSettings?: () => void;
      sidebarOpen?: boolean;
    } = {},
  ) => {
    setMobile(mobile);
    alepha = Alepha.create()
      .with(AlephaLogger)
      .with(AlephaDateTime)
      .with({ provide: LinkProvider, use: FakeLinkProvider })
      .with(AlephaReact)
      .with(AlephaReactI18n)
      .with(AlephaReactRouter);
    alepha.inject(Routes);
    alepha.inject(I18n);
    await alepha.start();
    await alepha.inject(I18nProvider).setLang("en");

    const projects = [
      row(1, "Lore"),
      row(2, "Minorca", "2026-10-01T00:00:00.000Z"),
      row(3, "Acme"),
    ];
    alepha.store.set(
      currentProjectAtom,
      projects.find((it) => it.id === currentId),
    );
    alepha.store.set(userProjectsAtom, {
      projects,
      totalCount: 3,
      ownedCount: 3,
      maxProjects: 10,
      canCreate: true,
    });
    alepha.store.set(userDockAtom, dock);

    render(
      <AlephaContext.Provider value={alepha}>
        <TooltipProvider>
          <SidebarProvider defaultOpen={options.sidebarOpen ?? true}>
            <ProjectSwitcher
              subtitle={options.subtitle}
              modeSwitch={options.modeSwitch}
              settingsActive={options.settingsActive}
              onOpenSettings={options.onOpenSettings}
            />
          </SidebarProvider>
        </TooltipProvider>
      </AlephaContext.Provider>,
    );
  };

  const open = async (currentId: number, dock: number[] = []) => {
    await mount(currentId, true, dock);
    fireEvent.click(screen.getByTestId("project-switcher"));
    await screen.findByText("Acme");
  };

  it("is a plain non-clickable title inside the project block on desktop (#Q5577)", async ({
    expect,
  }) => {
    await mount(1, false);

    const title = screen.getByTestId("project-title");
    expect(title.textContent).toContain("Lore");
    expect(title.tagName).toBe("DIV");
    expect(title.hasAttribute("aria-haspopup")).toBe(false);
    expect(screen.queryByTestId("project-switcher")).toBeNull();
    expect(screen.queryByTestId("project-card")).toBeNull();
  });

  it("renders modeSwitch inside the same project block frame on desktop and phone (#Q5577)", async ({
    expect,
  }) => {
    await mount(1, false, [], {
      modeSwitch: <div data-testid="fake-mode-switch">Switch</div>,
    });
    const desktopBlock = document.querySelector('[data-slot="project-block"]');
    expect(desktopBlock).toBeTruthy();
    expect(desktopBlock?.contains(screen.getByTestId("project-title"))).toBe(
      true,
    );
    expect(desktopBlock?.contains(screen.getByTestId("fake-mode-switch"))).toBe(
      true,
    );

    cleanup();
    await alepha?.stop();
    alepha = undefined;

    await mount(1, true, [], {
      modeSwitch: <div data-testid="fake-mode-switch">Switch</div>,
    });
    const mobileBlock = document.querySelector('[data-slot="project-block"]');
    expect(mobileBlock).toBeTruthy();
    expect(mobileBlock?.contains(screen.getByTestId("project-switcher"))).toBe(
      true,
    );
    expect(mobileBlock?.contains(screen.getByTestId("fake-mode-switch"))).toBe(
      true,
    );
  });

  it("renders the Settings cog in the project block on desktop, collapsed rail and phone (#Q5603)", async ({
    expect,
  }) => {
    let clicks = 0;
    const stopMounted = async () => {
      cleanup();
      await alepha?.stop();
      alepha = undefined;
    };

    await mount(1, false, [], {
      settingsActive: true,
      onOpenSettings: () => {
        clicks++;
      },
    });
    const desktopCog = screen.getByTestId("project-settings-button");
    expect(desktopCog.getAttribute("aria-label")).toBe("Settings");
    expect(desktopCog.getAttribute("aria-pressed")).toBe("true");
    expect(desktopCog.getAttribute("data-active")).toBe("true");
    expect(desktopCog.className).toContain("bg-muted");
    expect(screen.getByTestId("project-title").contains(desktopCog)).toBe(true);
    fireEvent.click(desktopCog);
    expect(clicks).toBe(1);

    await stopMounted();

    await mount(1, false, [], {
      sidebarOpen: false,
      settingsActive: false,
      onOpenSettings: () => {
        clicks++;
      },
    });
    const collapsedCog = screen.getByTestId("project-settings-button");
    expect(collapsedCog.getAttribute("aria-pressed")).toBe("false");
    expect(screen.getByTestId("project-title").contains(collapsedCog)).toBe(
      false,
    );
    expect(
      document
        .querySelector('[data-slot="project-block"]')
        ?.contains(collapsedCog),
    ).toBe(true);
    fireEvent.click(collapsedCog);
    expect(clicks).toBe(2);

    await stopMounted();

    await mount(1, true, [], {
      settingsActive: true,
      onOpenSettings: () => {
        clicks++;
      },
    });
    const mobileCog = screen.getByTestId("project-settings-button");
    expect(mobileCog.getAttribute("aria-pressed")).toBe("true");
    expect(
      document
        .querySelector('[data-slot="project-block"]')
        ?.contains(mobileCog),
    ).toBe(true);
    fireEvent.click(mobileCog);
    expect(clicks).toBe(3);
  });

  it("leaves an archived project out of the menu", async ({ expect }) => {
    await open(1);

    expect(screen.getAllByText("Lore").length).toBeGreaterThan(0);
    expect(screen.queryByText("Minorca")).toBeNull();
    // Archived projects are still one click away, in My projects.
    expect(screen.getByTestId("switcher-all-projects")).toBeTruthy();
  });

  it("keeps the archived project you are looking at", async ({ expect }) => {
    await open(2);

    // Once on the trigger, once in the menu.
    expect(screen.getAllByText("Minorca")).toHaveLength(2);
  });

  it("lists pinned projects first, in dock order, then the rest (#Q3441)", async ({
    expect,
  }) => {
    // Pinned: Acme then Lore; the archived Minorca stays out though pinned.
    await open(1, [3, 2, 1]);

    const titles = screen
      .getAllByRole("menuitem")
      .map((it) => it.querySelector(".truncate")?.textContent ?? "")
      .filter((text) => ["Lore", "Acme", "Minorca"].includes(text));
    expect(titles).toEqual(["Acme", "Lore"]);
  });

  it("renders a small muted subtitle below the project name on desktop, collapsed rail, and mobile, and omits it when absent (#Q5709)", async ({
    expect,
  }) => {
    const stopMounted = async () => {
      cleanup();
      await alepha?.stop();
      alepha = undefined;
    };

    // Desktop without subtitle: omitted.
    await mount(1, false);
    expect(screen.queryByTestId("project-rail-card-subtitle")).toBeNull();
    await stopMounted();

    // Desktop with subtitle: small muted text inside collapsible-hidden column.
    await mount(1, false, [], { subtitle: "1.3.0" });
    const desktopSub = screen.getByTestId("project-rail-card-subtitle");
    expect(desktopSub.textContent).toBe("1.3.0");
    expect(desktopSub.className).toContain("text-muted-foreground");
    expect(desktopSub.className).toContain("text-xs");
    expect(desktopSub.parentElement?.className).toContain(
      "group-data-[collapsible=icon]:hidden",
    );
    await stopMounted();

    // Desktop collapsed rail: subtitle remains inside the icon-hidden wrapper.
    await mount(1, false, [], { subtitle: "1.3.0", sidebarOpen: false });
    const collapsedSub = screen.getByTestId("project-rail-card-subtitle");
    expect(collapsedSub.parentElement?.className).toContain(
      "group-data-[collapsible=icon]:hidden",
    );
    await stopMounted();

    // Mobile with subtitle: rendered inside mobile switcher button.
    await mount(1, true, [], { subtitle: "1.3.0" });
    const mobileSub = screen.getByTestId("project-switcher-subtitle");
    expect(mobileSub.textContent).toBe("1.3.0");
    expect(mobileSub.className).toContain("text-muted-foreground");
    expect(mobileSub.className).toContain("text-xs");
    expect(screen.getByTestId("project-switcher").contains(mobileSub)).toBe(
      true,
    );
    await stopMounted();

    // Mobile without subtitle: omitted.
    await mount(1, true);
    expect(screen.queryByTestId("project-switcher-subtitle")).toBeNull();
  });
});
