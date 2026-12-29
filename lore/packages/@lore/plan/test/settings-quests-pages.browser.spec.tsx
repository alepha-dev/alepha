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
} from "@testing-library/react";
import { Alepha } from "alepha";
import { AlephaDateTime } from "alepha/datetime";
import { AlephaLogger } from "alepha/logger";
import { AlephaContext, AlephaReact } from "alepha/react";
import { AlephaReactI18n, I18nProvider } from "alepha/react/i18n";
import { $page, AlephaReactRouter } from "alepha/react/router";
import { LinkProvider } from "alepha/server/links";
import { setupJsdomMocks } from "alepha/testing/react";
import type { ReactNode } from "react";
import { afterEach, beforeAll, beforeEach, describe, it } from "vitest";

import { currentAreasAtom } from "../src/web/app/atoms/currentAreasAtom.ts";
import ProjectSettingsAreasPage from "../src/web/app/components/project/settings/ProjectSettingsAreasPage.tsx";
import ProjectSettingsBoardPage from "../src/web/app/components/project/settings/ProjectSettingsBoardPage.tsx";
import ProjectSettingsEntriesPage from "../src/web/app/components/project/settings/ProjectSettingsEntriesPage.tsx";
import ProjectSettingsTagColors from "../src/web/app/components/project/settings/ProjectSettingsTagColors.tsx";
import ProjectSettingsWorkPage from "../src/web/app/components/project/settings/ProjectSettingsWorkPage.tsx";
import { PlanI18n } from "../src/web/app/services/PlanI18n.ts";
import { WorkShell } from "../src/web/app/shell/WorkShell.ts";

class FakeRouter {
  projectSettingsWork = $page({
    name: "projectSettingsWork",
    path: "/:projectSlug/settings/work",
    component: () => null,
  });
  projectSettingsTagColors = $page({
    name: "projectSettingsTagColors",
    path: "/:projectSlug/settings/work/tags",
    component: () => null,
  });
  projectSettingsFeedback = $page({
    name: "projectSettingsFeedback",
    path: "/:projectSlug/settings/work/feedback",
    component: () => null,
  });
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

/**
 * The pages behind Settings > Quests' tabs (#Q6488), one component each.
 */
describe("Settings > Quests' pages", () => {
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

  const mount = async (page: ReactNode, prepare?: (alepha: Alepha) => void) => {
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
    prepare?.(alepha);
    alepha.store.set(currentProjectAtom, {
      ...projectFixture({ capabilities: ["plan"] }),
      kanbanColumns: ["In Progress", "Review"],
    });

    return render(
      <AlephaContext.Provider value={alepha}>
        <DialogProvider>{page}</DialogProvider>
      </AlephaContext.Provider>,
    );
  };

  it("Quests holds Plan's options alone, without Requirements' own", async ({
    expect,
  }) => {
    const { container } = await mount(<ProjectSettingsWorkPage />);

    expect(container.querySelector("#quests")).toBeTruthy();
    expect(screen.getByText("Estimates")).toBeTruthy();
    expect(screen.getByText("Hide My quests")).toBeTruthy();
    expect(screen.queryByText("Block a release on a failing Must")).toBeNull();
    for (const id of ["#board", "#areas", "#tags", "#feedback"]) {
      expect(container.querySelector(id), id).toBeNull();
    }
  });

  it("an anchor of the page's sections opens the tab each became, and nothing else moves", async ({
    expect,
  }) => {
    const open = async (address: string) => {
      window.history.replaceState(null, "", address);
      await mount(<ProjectSettingsWorkPage />);
      // Long enough for a push to have written the address.
      await new Promise((resolve) => setTimeout(resolve, 50));
      const { pathname, hash } = window.location;
      cleanup();
      await alepha?.stop();
      return pathname + hash;
    };
    const work = "/acme/settings/work";

    expect(await open(`${work}#tags`)).toBe(`${work}/tags`);
    expect(await open(`${work}#errors`)).toBe(`${work}/feedback#errors`);
    expect(await open(`${work}#quests`)).toBe(`${work}#quests`);
    // The address of the tab being left, while this page renders.
    expect(await open(`${work}/feedback#errors`)).toBe(
      `${work}/feedback#errors`,
    );
    window.history.replaceState(null, "", "/");
  });

  it("Kanban lists the project's columns", async ({ expect }) => {
    await mount(<ProjectSettingsBoardPage />);

    expect(screen.getAllByTestId("kanban-settings-column")).toHaveLength(2);
  });

  it("Tags lists every tag, with no scroll box of its own", async ({
    expect,
  }) => {
    const { container } = await mount(<ProjectSettingsTagColors />);

    await waitFor(() => {
      expect(screen.getAllByTestId("tag-color-row")).toHaveLength(3);
    });
    expect(container.querySelector("[class*=max-h-]")).toBeNull();
  });

  it("Areas lists the areas, and a delete refetches them into currentAreasAtom", async ({
    expect,
  }) => {
    await mount(<ProjectSettingsAreasPage />);

    expect(await screen.findByText("alepha/core")).toBeTruthy();
    expect(screen.getByText("lore/quests")).toBeTruthy();
    expect(alepha!.store.get(currentAreasAtom)?.map((a) => a.name)).toEqual([
      "alepha/core",
      "lore/quests",
    ]);

    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    fireEvent.click(await screen.findByRole("button", { name: "Confirm" }));

    await waitFor(() => {
      expect(screen.queryByText("lore/quests")).toBeNull();
      expect(alepha!.store.get(currentAreasAtom)?.map((a) => a.name)).toEqual([
        "alepha/core",
      ]);
    });
  });

  it("Areas fetches and draws nothing for a member without area:read", async ({
    expect,
  }) => {
    FakeLinkProvider.canReadAreas = false;
    const { container } = await mount(<ProjectSettingsAreasPage />);

    expect(container.querySelector("#areas")).toBeNull();
    expect(FakeLinkProvider.getAreasCalls).toBe(0);
  });

  it("Feedback draws the registered sections, in their order", async ({
    expect,
  }) => {
    const { container } = await mount(<ProjectSettingsEntriesPage />, (app) =>
      app.inject(SettingsEntriesRegistry).register({
        key: "errors-stub",
        order: 20,
        visible: () => true,
        component: () => <section id="errors">Errors</section>,
      }),
    );

    await waitFor(() => {
      expect(
        [...container.querySelectorAll("#feedback, #errors")].map(
          (it) => it.id,
        ),
      ).toEqual(["feedback", "errors"]);
    });
    expect(screen.getByText("Trusted reporters")).toBeTruthy();
  });
});
