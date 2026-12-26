import { SidebarProvider, TooltipProvider } from "@alepha/ui";
import { AppShell } from "@alepha/ui/shell";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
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
import ProjectSwitcherHeaderIcon from "./ProjectSwitcherHeaderIcon.tsx";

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
      settingsHref?: string;
      sidebarOpen?: boolean;
      headerIcon?: boolean;
    } = {},
    current: { permissions?: string[]; memberCount?: number } = {},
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
    const found = projects.find((it) => it.id === currentId);
    alepha.store.set(
      currentProjectAtom,
      found ? { ...found, ...current } : undefined,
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
              settingsHref={options.settingsHref}
            />
            {options.headerIcon && found && (
              <ProjectSwitcherHeaderIcon project={found} />
            )}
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

  it("opens the project card from the logo on desktop, for a viewer and an editor (#Q5785)", async ({
    expect,
  }) => {
    for (const permissions of [[], ["project:update", "quest:create"]]) {
      await mount(1, false, [], {}, { permissions, memberCount: 4 });

      const title = screen.getByTestId("project-title");
      expect(title.textContent).toContain("Lore");
      // The block keeps its design: the title row itself is no button.
      expect(title.tagName).toBe("DIV");
      expect(screen.queryByTestId("project-switcher")).toBeNull();
      expect(screen.queryByTestId("project-card")).toBeNull();

      const trigger = screen.getByTestId("project-card-trigger");
      expect(trigger.tagName).toBe("BUTTON");
      expect(trigger.getAttribute("aria-haspopup")).toBe("dialog");
      expect(trigger.getAttribute("aria-label")).toBe(
        "Lore, open the project card",
      );
      expect(title.contains(trigger)).toBe(true);
      // The logo is inside the trigger.
      expect(trigger.contains(screen.getByTestId("project-rail-card"))).toBe(
        true,
      );

      fireEvent.click(trigger);
      const card = await screen.findByTestId("project-card");
      expect(card.textContent).toContain("Lore");
      expect(screen.getByTestId("project-card-members").textContent).toBe("4");
      expect(screen.getByTestId("project-card-created")).toBeTruthy();

      cleanup();
      await alepha?.stop();
      alepha = undefined;
    }
  });

  it("opens the same card from the icon of the collapsed rail (#Q5785)", async ({
    expect,
  }) => {
    await mount(1, false, [], { sidebarOpen: false });
    fireEvent.click(screen.getByTestId("project-card-trigger"));
    expect(await screen.findByTestId("project-card")).toBeTruthy();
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

  it("renders the Settings cog as a link in the project block on desktop, collapsed rail and phone (#Q5603, #Q5762)", async ({
    expect,
  }) => {
    const stopMounted = async () => {
      cleanup();
      await alepha?.stop();
      alepha = undefined;
    };
    const href = "/lore/settings";
    // `fireEvent` answers false when the click's default was prevented: the
    // router took a plain click for an in-place navigation, or the cog
    // ignored it. True leaves it to the browser: a new tab (#Q5762).
    const plainClick = (el: HTMLElement) => fireEvent.click(el);
    const newTabClicks = (el: HTMLElement) => [
      fireEvent.click(el, { ctrlKey: true }),
      fireEvent.click(el, { metaKey: true }),
      fireEvent.click(el, { button: 1 }),
    ];

    await mount(1, false, [], { settingsActive: true, settingsHref: href });
    const desktopCog = screen.getByTestId("project-settings-button");
    expect(desktopCog.tagName).toBe("A");
    expect(desktopCog.getAttribute("href")).toBe(href);
    expect(desktopCog.getAttribute("aria-label")).toBe("Settings");
    expect(desktopCog.getAttribute("aria-current")).toBe("page");
    expect(desktopCog.getAttribute("data-active")).toBe("true");
    expect(desktopCog.className).toContain("bg-muted");
    expect(desktopCog.className).toContain("size-7");
    expect(screen.getByTestId("project-title").contains(desktopCog)).toBe(true);
    // Already in Settings: a plain click stays put, a new tab still opens.
    expect(plainClick(desktopCog)).toBe(false);
    expect(newTabClicks(desktopCog)).toEqual([true, true, true]);

    await stopMounted();

    await mount(1, false, [], {
      sidebarOpen: false,
      settingsActive: false,
      settingsHref: href,
    });
    const collapsedCog = screen.getByTestId("project-settings-button");
    expect(collapsedCog.tagName).toBe("A");
    expect(collapsedCog.getAttribute("href")).toBe(href);
    expect(collapsedCog.getAttribute("aria-current")).toBeNull();
    expect(collapsedCog.className).toContain("size-8");
    expect(screen.getByTestId("project-title").contains(collapsedCog)).toBe(
      false,
    );
    expect(
      document
        .querySelector('[data-slot="project-block"]')
        ?.contains(collapsedCog),
    ).toBe(true);
    expect(newTabClicks(collapsedCog)).toEqual([true, true, true]);
    // A plain click is the router's: it navigates in place.
    expect(plainClick(collapsedCog)).toBe(false);

    await stopMounted();

    await mount(1, true, [], { settingsActive: true, settingsHref: href });
    const mobileCog = screen.getByTestId("project-settings-button");
    expect(mobileCog.tagName).toBe("A");
    expect(mobileCog.getAttribute("href")).toBe(href);
    expect(mobileCog.getAttribute("aria-current")).toBe("page");
    expect(
      document
        .querySelector('[data-slot="project-block"]')
        ?.contains(mobileCog),
    ).toBe(true);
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

  it("opens the same menu from the header's icon as from the sidebar's block (#Q6374)", async ({
    expect,
  }) => {
    await mount(1, true, [3, 1], { headerIcon: true });
    const entries = () =>
      screen.getAllByRole("menuitem").map((it) => ({
        text: it.textContent,
        href: it.getAttribute("href"),
        checked: it.querySelector(".lucide-check") !== null,
      }));

    fireEvent.click(screen.getByTestId("project-switcher"));
    await screen.findByText("Acme");
    const sidebar = entries();
    fireEvent.click(screen.getByRole("menuitem", { name: /Lore/ }));
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());

    const icon = screen.getByRole("button", { name: "Lore, switch project" });
    expect(icon.tagName).toBe("BUTTON");
    fireEvent.click(icon);
    await screen.findByText("Acme");
    expect(entries()).toEqual(sidebar);
    expect(sidebar.filter((it) => it.checked)).toHaveLength(1);
    expect(sidebar.map((it) => it.href)).toEqual([
      "/",
      "/acme",
      "/lore",
      null,
      "/new-project",
    ]);
  });

  it("opens the menu beside a step that is a link, without following it (#Q6374)", async ({
    expect,
  }) => {
    await mount(1, true);
    cleanup();
    render(
      <AlephaContext.Provider value={alepha!}>
        <AppShell
          breadcrumbs={[
            {
              label: "Quests",
              href: "/lore/quests",
              before: <ProjectSwitcherHeaderIcon project={row(1, "Lore")} />,
            },
            { label: "Leaf" },
          ]}
        >
          <div />
        </AppShell>
      </AlephaContext.Provider>,
    );
    const icon = screen.getByTestId("project-switcher-icon");
    const link = screen.getByRole("link", { name: "Quests" });
    expect(icon.closest("a")).toBeNull();
    expect(icon.closest("li")).toBe(link.closest("li"));

    let followed = false;
    link.addEventListener("click", () => {
      followed = true;
    });
    fireEvent.click(icon);
    expect(await screen.findByRole("menuitem", { name: /Acme/ })).toBeTruthy();
    expect(followed).toBe(false);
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
