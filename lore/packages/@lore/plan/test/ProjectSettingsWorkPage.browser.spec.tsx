import { DialogProvider } from "@alepha/ui";
import { projectFixture, virtualClientFake } from "@lore/core/testing";
import {
  CapabilityRowRegistry,
  currentProjectAtom,
  I18n,
  ProjectBlockerRegistry,
  ProjectShellRegistry,
  SettingsEntriesRegistry,
} from "@lore/core/web";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { Alepha } from "alepha";
import { AlephaDateTime } from "alepha/datetime";
import { AlephaLogger } from "alepha/logger";
import { AlephaContext, AlephaReact } from "alepha/react";
import { AlephaReactI18n, I18nProvider } from "alepha/react/i18n";
import { $page, AlephaReactRouter } from "alepha/react/router";
import { LinkProvider } from "alepha/server/links";
import { setupJsdomMocks } from "alepha/testing/react";
import { afterEach, beforeAll, beforeEach, describe, it } from "vitest";

import { currentAreasAtom } from "../src/web/app/atoms/currentAreasAtom.ts";
import ProjectSettingsWorkPage from "../src/web/app/components/project/settings/ProjectSettingsWorkPage.tsx";
import { PlanI18n } from "../src/web/app/services/PlanI18n.ts";
import { WorkShell } from "../src/web/app/shell/WorkShell.ts";

class FakeRouter {
  projectSettingsArea = $page({
    name: "projectSettingsArea",
    path: "/:projectSlug/settings/areas/:areaId",
    component: () => null,
  });
}

const INITIAL_AREAS = [
  {
    id: 1,
    projectId: 1,
    name: "alepha/core",
    description: "Core container",
    questCount: 4,
    openQuestCount: 2,
    createdAt: "2026-10-01T00:00:00.000Z",
    updatedAt: "2026-10-01T00:00:00.000Z",
  },
  {
    id: 2,
    projectId: 1,
    name: "lore/quests",
    description: "Quest tracker",
    questCount: 0,
    openQuestCount: 0,
    createdAt: "2026-10-01T00:00:00.000Z",
    updatedAt: "2026-10-01T00:00:00.000Z",
  },
];

class FakeLinkProvider extends LinkProvider {
  static canReadAreas = true;
  static getAreasCalls = 0;
  static areas = INITIAL_AREAS;

  // matches the real client's own loose virtual-action shape
  override client(): any {
    return virtualClientFake(
      {
        getAreas: async () => {
          FakeLinkProvider.getAreasCalls += 1;
          return FakeLinkProvider.areas;
        },
        deleteArea: async ({ params }: { params: { id: number } }) => {
          FakeLinkProvider.areas = FakeLinkProvider.areas.filter(
            (area) => area.id !== params.id,
          );
        },
        listQuestTags: async () => ["bug", "feat", "ui"],
        listTrustedReporters: async () => [],
      },
      { can: FakeLinkProvider.canReadAreas },
    );
  }
}

describe("Settings > General > Quests (#Q5501, #Q5574)", () => {
  let alepha: Alepha | undefined;

  beforeAll(() => {
    setupJsdomMocks();
  });

  beforeEach(() => {
    FakeLinkProvider.canReadAreas = true;
    FakeLinkProvider.getAreasCalls = 0;
    FakeLinkProvider.areas = [...INITIAL_AREAS];
  });

  afterEach(async () => {
    cleanup();
    await alepha?.stop();
    alepha = undefined;
  });

  const mount = async () => {
    alepha = Alepha.create()
      .with(AlephaLogger)
      .with(AlephaDateTime)
      .with({ provide: LinkProvider, use: FakeLinkProvider })
      .with(AlephaReact)
      .with(AlephaReactRouter)
      .with(AlephaReactI18n)
      .with(I18n)
      .with(PlanI18n)
      .with(ProjectShellRegistry)
      .with(CapabilityRowRegistry)
      .with(ProjectBlockerRegistry)
      .with(WorkShell)
      .with(FakeRouter);
    await alepha.start();
    await alepha.inject(I18nProvider).setLang("en");
    alepha.store.set(currentProjectAtom, {
      ...projectFixture({ capabilities: ["plan"] }),
      kanbanColumns: ["In Progress", "Review"],
    });

    return render(
      <AlephaContext.Provider value={alepha}>
        <DialogProvider>
          <ProjectSettingsWorkPage />
        </DialogProvider>
      </AlephaContext.Provider>,
    );
  };

  it("renders Quests options, Board, Areas, and Tags in categorized SettingsSections with bounded scroll containers and syncs currentAreasAtom", async ({
    expect,
  }) => {
    const { container } = await mount();

    expect(container.querySelector("#quests")).toBeTruthy();
    expect(container.querySelector("#board")).toBeTruthy();
    expect(container.querySelector("#areas")).toBeTruthy();
    expect(container.querySelector("#tags")).toBeTruthy();

    await waitFor(() => {
      expect(screen.getByText("alepha/core")).toBeTruthy();
      expect(screen.getByText("lore/quests")).toBeTruthy();
      expect(screen.getAllByTestId("tag-color-row")).toHaveLength(3);
    });

    expect(alepha!.store.get(currentAreasAtom)?.map((a) => a.name)).toEqual([
      "alepha/core",
      "lore/quests",
    ]);

    const areasScroll = screen.getByTestId("settings-areas-scroll");
    expect(areasScroll.className).toContain("max-h-");
    expect(areasScroll.className).toContain("overflow-y-auto");

    const tagsScroll = screen.getByTestId("settings-tags-scroll");
    expect(tagsScroll.className).toContain("max-h-");
    expect(tagsScroll.className).toContain("overflow-y-auto");

    expect(screen.getAllByTestId("kanban-settings-column")).toHaveLength(2);

    // Deleting an empty area refetches and keeps currentAreasAtom in sync.
    fireEvent.click(
      within(areasScroll).getByRole("button", { name: "Delete" }),
    );
    fireEvent.click(await screen.findByRole("button", { name: "Confirm" }));

    await waitFor(() => {
      expect(screen.queryByText("lore/quests")).toBeNull();
      expect(alepha!.store.get(currentAreasAtom)?.map((a) => a.name)).toEqual([
        "alepha/core",
      ]);
    });
  });

  it("skips fetching and hides the Areas section when the member lacks area:read", async ({
    expect,
  }) => {
    FakeLinkProvider.canReadAreas = false;
    const { container } = await mount();

    expect(container.querySelector("#quests")).toBeTruthy();
    expect(container.querySelector("#board")).toBeTruthy();
    expect(container.querySelector("#areas")).toBeNull();
    expect(container.querySelector("#tags")).toBeTruthy();
    expect(FakeLinkProvider.getAreasCalls).toBe(0);
  });

  it("renders registered Entries sections (Feedback and Errors) below Tags (#Q5574)", async ({
    expect,
  }) => {
    alepha = Alepha.create()
      .with(AlephaLogger)
      .with(AlephaDateTime)
      .with({ provide: LinkProvider, use: FakeLinkProvider })
      .with(AlephaReact)
      .with(AlephaReactRouter)
      .with(AlephaReactI18n)
      .with(I18n)
      .with(PlanI18n)
      .with(ProjectShellRegistry)
      .with(CapabilityRowRegistry)
      .with(ProjectBlockerRegistry)
      .with(WorkShell)
      .with(FakeRouter);
    await alepha.start();
    await alepha.inject(I18nProvider).setLang("en");
    alepha.inject(SettingsEntriesRegistry).register({
      key: "errors-stub",
      order: 20,
      visible: () => true,
      component: () => (
        <section id="errors" data-testid="errors-entry">
          Errors
        </section>
      ),
    });
    alepha.store.set(currentProjectAtom, {
      ...projectFixture({
        capabilities: ["plan"],
        options: { plan: { feedback: true } },
      }),
      kanbanColumns: ["In Progress"],
    });

    const { container } = render(
      <AlephaContext.Provider value={alepha}>
        <DialogProvider>
          <ProjectSettingsWorkPage />
        </DialogProvider>
      </AlephaContext.Provider>,
    );

    await waitFor(() => {
      expect(container.querySelector("#feedback")).toBeTruthy();
      expect(container.querySelector("#errors")).toBeTruthy();
    });
    expect(screen.getByText("Trusted reporters")).toBeTruthy();
  });
});
