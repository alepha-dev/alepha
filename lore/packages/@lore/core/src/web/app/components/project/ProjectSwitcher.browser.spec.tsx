import { SidebarProvider } from "@alepha/ui";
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
        <SidebarProvider>
          <ProjectSwitcher />
        </SidebarProvider>
      </AlephaContext.Provider>,
    );
  };

  const open = async (currentId: number, dock: number[] = []) => {
    await mount(currentId, true, dock);
    fireEvent.click(screen.getByTestId("project-switcher"));
    await screen.findByText("Acme");
  };

  it("is a plain title on desktop, where the rail switches", async ({
    expect,
  }) => {
    await mount(1, false);

    expect(screen.getByTestId("project-title").textContent).toContain("Lore");
    expect(screen.queryByTestId("project-switcher")).toBeNull();
  });

  it("opens the project's card from the desktop title (#Q4834)", async ({
    expect,
  }) => {
    await mount(1, false);
    // A Viewer: no `project:update`.
    alepha!.store.set(currentProjectAtom, {
      ...row(1, "Lore"),
      permissions: ["project:read"],
    });
    // Closed, the title is on the page once.
    expect(screen.queryByTestId("project-card")).toBeNull();
    expect(screen.getAllByText("Lore")).toHaveLength(1);

    const title = await screen.findByTestId("project-title");
    expect(title.tagName).toBe("BUTTON");
    fireEvent.click(title);

    const card = await screen.findByTestId("project-card");
    expect(card.textContent).toContain("Lore");
    expect(card.textContent).toContain("Created");
    // No slug line under the title (#Q4847).
    expect(card.textContent).not.toContain("/lore");
    // Absent facts are left out: the fixture has no repository and the
    // overview row no member count.
    expect(screen.queryByTestId("project-card-repository")).toBeNull();
    expect(screen.queryByTestId("project-card-members")).toBeNull();
    // No Settings link (#Q4847).
    expect(screen.queryByTestId("project-card-settings")).toBeNull();
    expect(card.textContent).not.toContain("Settings");
  });

  it("shows the repository and the members when the project has them, and no Settings link or slug for an editor (#Q4834, #Q4847)", async ({
    expect,
  }) => {
    await mount(1, false);
    alepha!.store.set(currentProjectAtom, {
      ...row(1, "Lore"),
      repositoryUrl: "https://bot:secret@github.com/acme/lore.git",
      memberCount: 4,
      permissions: ["project:update"],
    });
    fireEvent.click(await screen.findByTestId("project-title"));

    const card = await screen.findByTestId("project-card");
    expect(screen.getByTestId("project-card-repository").textContent).toBe(
      "github.com/acme/lore",
    );
    expect(screen.getByTestId("project-card-members").textContent).toBe("4");
    expect(screen.queryByTestId("project-card-settings")).toBeNull();
    expect(card.textContent).not.toContain("Settings");
    // The repository's link holds "/lore"; the slug line is gone.
    expect(card.textContent).not.toContain("Lore/lore");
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
});
