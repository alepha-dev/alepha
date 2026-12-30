import { DndContext } from "@alepha/ui/sortable";
import type { KanbanCardStyle } from "@lore/core/schemas";
import { projectFixture } from "@lore/core/testing";
import { currentProjectAtom, I18n } from "@lore/core/web";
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
import { AlephaContext, AlephaReact, useStore } from "alepha/react";
import { AlephaReactI18n, I18nProvider } from "alepha/react/i18n";
import { LinkProvider } from "alepha/server/links";
import { setupJsdomMocks } from "alepha/testing/react";
import { afterEach, beforeAll, describe, it } from "vitest";

import type { QuestResource } from "../../../../../api/schemas/questResourceSchema.ts";
import { PlanI18n } from "../../../services/PlanI18n.ts";
import KanbanCard from "../../kanban/KanbanCard.tsx";
import ProjectSettingsBoardCardStyle from "./ProjectSettingsBoardCardStyle.tsx";

const projectOf = (kanbanCardStyle?: KanbanCardStyle) => ({
  ...projectFixture({ id: 7 }),
  kanbanCardStyle,
});

class ProjectLinks extends LinkProvider {
  allowed = true;
  /**
   * The bodies `updateProjectById` received.
   */
  updates: Array<{ kanbanCardStyle: KanbanCardStyle | null }> = [];

  override client(): any {
    return {
      updateProjectById: Object.assign(
        async (request: {
          body: { kanbanCardStyle: KanbanCardStyle | null };
        }) => {
          this.updates.push(request.body);
          return projectOf(request.body.kanbanCardStyle ?? undefined);
        },
        { can: () => this.allowed },
      ),
    };
  }
}

const QUEST = {
  id: 1,
  shortId: 12,
  title: "Ship the board",
  area: "web",
  priority: "medium",
  tags: [],
  objectives: [],
  metadata: {
    status: "todo",
    objectivesProgress: { completed: 0, waived: 0, total: 0 },
  },
  createdAt: "2026-12-30T10:00:00.000Z",
} as unknown as QuestResource;

/**
 * The setting, and a card fed from the project as the board feeds it.
 */
const Page = () => {
  const [project] = useStore(currentProjectAtom);
  return (
    <>
      <ProjectSettingsBoardCardStyle />
      <DndContext>
        <KanbanCard
          quest={QUEST}
          onSelect={() => {}}
          areaDotClass=""
          cardStyle={project?.kanbanCardStyle}
        />
      </DndContext>
    </>
  );
};

describe("ProjectSettingsBoardCardStyle (#Q6608)", () => {
  let alepha: Alepha | undefined;

  beforeAll(() => {
    setupJsdomMocks();
  });

  afterEach(async () => {
    cleanup();
    await alepha?.stop();
    alepha = undefined;
  });

  const mount = async (
    options: { style?: KanbanCardStyle; allowed?: boolean } = {},
  ) => {
    alepha = Alepha.create()
      .with({ provide: LinkProvider, use: ProjectLinks })
      .with(AlephaLogger)
      .with(AlephaDateTime)
      .with(AlephaReact)
      .with(AlephaReactI18n);
    alepha.inject(I18n);
    alepha.inject(PlanI18n);
    const links = alepha.inject(LinkProvider) as ProjectLinks;
    links.allowed = options.allowed ?? true;
    await alepha.start();
    await alepha.inject(I18nProvider).setLang("en");
    alepha.store.set(currentProjectAtom, projectOf(options.style));
    render(
      <AlephaContext.Provider value={alepha}>
        <Page />
      </AlephaContext.Provider>,
    );
    return links;
  };

  const styleOf = () =>
    screen.getByTestId("kanban-card").getAttribute("data-card-style");

  const pick = async (label: string) => {
    fireEvent.click(screen.getByTestId("project-settings-card-style"));
    fireEvent.click(await screen.findByRole("option", { name: label }));
  };

  it("is Compact until the project chooses Clean, which every card then draws", async ({
    expect,
  }) => {
    const links = await mount();
    expect(
      screen.getByTestId("project-settings-card-style").textContent,
    ).toContain("Compact");
    expect(styleOf()).toBe("compact");

    await pick("Clean");
    await waitFor(() => expect(styleOf()).toBe("clean"));
    expect(links.updates).toEqual([{ kanbanCardStyle: "clean" }]);
  });

  it("stores Compact as no value", async ({ expect }) => {
    const links = await mount({ style: "clean" });
    expect(styleOf()).toBe("clean");

    await pick("Compact");
    await waitFor(() => expect(styleOf()).toBe("compact"));
    expect(links.updates).toEqual([{ kanbanCardStyle: null }]);
  });

  it("is read-only without the right to edit the project", async ({
    expect,
  }) => {
    await mount({ style: "clean", allowed: false });
    const control = screen.getByTestId("project-settings-card-style");
    expect(
      control.hasAttribute("disabled") ||
        control.getAttribute("aria-disabled") === "true" ||
        control.hasAttribute("data-disabled"),
    ).toBe(true);
    expect(control.textContent).toContain("Clean");
  });
});
