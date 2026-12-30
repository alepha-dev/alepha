import { DialogProvider, Toaster } from "@alepha/ui";
import { ActionErrorToaster } from "@alepha/ui/shell";
import { projectFixture, virtualClientFake } from "@lore/core/testing";
import {
  currentProjectAtom,
  ResourceTabRegistry,
  I18n,
  MemberFeedHub,
  type PinnedPromptItem,
  PinnedPromptsSlot,
} from "@lore/core/web";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Alepha } from "alepha";
import { AlephaDateTime } from "alepha/datetime";
import { AlephaLogger } from "alepha/logger";
import { AlephaContext, AlephaReact } from "alepha/react";
import { AlephaReactI18n, I18nProvider } from "alepha/react/i18n";
import { $page, AlephaReactRouter } from "alepha/react/router";
import { LinkProvider } from "alepha/server/links";
import { setupJsdomMocks } from "alepha/testing/react";
import { afterEach, beforeAll, describe, expect, it } from "vitest";

import type { EpicResource } from "../../../../../api/schemas/epicResourceSchema.ts";
import type { QuestResource } from "../../../../../api/schemas/questResourceSchema.ts";
import { currentQuestCountAtom } from "../../../atoms/currentQuestCountAtom.ts";
import { PlanI18n } from "../../../services/PlanI18n.ts";
import { WorkShell } from "../../../shell/WorkShell.ts";
import ProjectEpic from "./ProjectEpic.tsx";

const epicOf = (id: number): EpicResource =>
  ({
    id,
    number: id,
    projectId: 1,
    title: `Epic ${id}`,
    description: "",
    status: "draft",
    createdAt: "2026-09-01T10:00:00.000Z",
    updatedAt: "2026-09-01T10:00:00.000Z",
    progress: { completed: 0, inProgress: 0, shelved: 0, total: 0 },
  }) as unknown as EpicResource;

const questOf = (id: number): QuestResource =>
  ({
    id,
    shortId: id,
    title: `Quest ${id}`,
    area: "lore/ui",
    metadata: { status: "todo" },
  }) as unknown as QuestResource;

/**
 * Answers the second epic at once, and holds the first epic's quests until
 * the case lets them go.
 */
class FakeLinkProvider extends LinkProvider {
  activityQueries: Array<Record<string, unknown>> = [];
  release: () => void = () => {};
  // One gate for the whole provider: `client()` is called once per
  // `useClient`, and a gate built per call would release the wrong one.
  held = new Promise<void>((resolve) => {
    this.release = resolve;
  });

  // matches the real client's own loose virtual-action shape
  override client(): any {
    const held = this.held;
    return virtualClientFake({
      getQuests: async (request: {
        query: { epic: number; status?: string };
      }) => {
        if (request.query.status === "shelved") return { content: [] };
        if (request.query.epic === 1) {
          await held;
          return { content: [questOf(11), questOf(12), questOf(13)] };
        }
        return { content: [questOf(21)] };
      },
      list: async () => [],
      getProjectActivity: async (request: {
        query: Record<string, unknown>;
      }) => {
        this.activityQueries.push(request.query);
        return {
          content: [],
          page: {
            number: 0,
            size: 25,
            offset: 0,
            numberOfElements: 0,
            totalElements: 0,
            totalPages: 1,
            isEmpty: true,
            isFirst: true,
            isLast: true,
          },
        };
      },
      getProjectUsers: async () => [],
      getProjectActivityFilters: async () => ({
        types: [],
        actions: [],
        pairs: [],
        bots: [],
      }),
    });
  }
}

/**
 * `ProjectEpic` reads an epic's quests through a `useQuery` keyed on the epic
 * (#E59, #Q2326). The effect it replaced had no race guard: moving from one
 * epic to the next while the first one's quests were still on their way let
 * them land on the second epic's page.
 */
describe("ProjectEpic", () => {
  let alepha: Alepha | undefined;

  beforeAll(() => {
    setupJsdomMocks();
  });

  afterEach(async () => {
    await alepha?.stop();
    alepha = undefined;
  });

  const questCount = () =>
    screen
      .getByRole("radio", { name: /Quests/ })
      .querySelector('[data-slot="segmented-count"]')?.textContent;

  it("never shows the previous epic's quests after moving to the next one", async () => {
    alepha = Alepha.create()
      .with(AlephaLogger)
      .with(AlephaDateTime)
      .with({ provide: LinkProvider, use: FakeLinkProvider })
      .with(AlephaReact)
      .with(AlephaReactRouter)
      .with(AlephaReactI18n);
    alepha.inject(MemberFeedHub);
    alepha.inject(I18n);
    alepha.inject(PlanI18n);
    // The tabs other modules add here (#E75, #Q2624); none in this spec.
    alepha.inject(ResourceTabRegistry);
    // Work registers the agent prompt kinds the page offers (#E75, #Q2624).
    alepha.inject(WorkShell);
    // Core's pins slot (#E175), read by the page's robot button.
    alepha.inject(PinnedPromptsSlot);
    await alepha.start();
    await alepha.inject(I18nProvider).setLang("en");
    alepha.store.set(currentProjectAtom, projectFixture());
    const fake = alepha.inject(FakeLinkProvider);
    const app = alepha;

    const page = (epic: EpicResource) => (
      <AlephaContext.Provider value={app}>
        <DialogProvider>
          <Toaster visibleToasts={20} />
          <ActionErrorToaster />
          <ProjectEpic epic={epic} />
        </DialogProvider>
      </AlephaContext.Provider>
    );

    const view = render(page(epicOf(1)));
    await screen.findByRole("radio", { name: /Quests/ });
    // The first epic's quests are still on their way.
    expect(questCount()).toBeUndefined();

    view.rerender(page(epicOf(2)));
    await waitFor(() => expect(questCount()).toBe("1"));

    // The first epic's answer lands late, on the second epic's page.
    fake.release();
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(questCount()).toBe("1");

    // Activity is loaded only when its shareable tab is selected, and the
    // request uses the epic number recorded on audit rows rather than its id.
    expect(fake.activityQueries).toHaveLength(0);
    fireEvent.click(screen.getByRole("radio", { name: "Activity" }));
    await waitFor(() => expect(fake.activityQueries).toHaveLength(1));
    expect(fake.activityQueries[0]).toMatchObject({
      resourceType: "epic",
      resourceId: "2",
    });
  });
});

/**
 * Edit opens the title and description sheet, and the page offers it only
 * while the plan is open (#Q2353): a started or completed epic's plan is
 * frozen. The server keeps accepting the update in every status; that half is
 * `EpicController.spec.ts`'s.
 */
/**
 * The page the blocked lock links to (#Q4509).
 */
class EpicRoutes {
  projectEpic = $page({
    name: "projectEpic",
    path: "/:projectSlug/epics/:epicNumber",
    component: () => null,
  });
}

describe("ProjectEpic, the Edit button", () => {
  let alepha: Alepha | undefined;

  beforeAll(() => {
    setupJsdomMocks();
  });

  afterEach(async () => {
    await alepha?.stop();
    alepha = undefined;
  });

  const mount = async (
    status: EpicResource["status"],
    over: Partial<EpicResource> = {},
  ) => {
    alepha = Alepha.create()
      .with(AlephaLogger)
      .with(AlephaDateTime)
      .with({ provide: LinkProvider, use: FakeLinkProvider })
      .with(AlephaReact)
      .with(AlephaReactRouter)
      .with(AlephaReactI18n)
      .with(EpicRoutes);
    alepha.inject(MemberFeedHub);
    alepha.inject(I18n);
    alepha.inject(PlanI18n);
    // The tabs other modules add here (#E75, #Q2624); none in this spec.
    alepha.inject(ResourceTabRegistry);
    // Work registers the agent prompt kinds the page offers (#E75, #Q2624).
    alepha.inject(WorkShell);
    // Core's pins slot (#E175), read by the page's robot button.
    alepha.inject(PinnedPromptsSlot);
    await alepha.start();
    await alepha.inject(I18nProvider).setLang("en");
    alepha.store.set(currentProjectAtom, projectFixture());

    render(
      <AlephaContext.Provider value={alepha}>
        <DialogProvider>
          <ProjectEpic
            epic={{ ...epicOf(5), status, ...over } as EpicResource}
          />
        </DialogProvider>
      </AlephaContext.Provider>,
    );
    // The header has rendered once the tab bar has.
    await screen.findByRole("radio", { name: /Quests/ });
  };

  const edit = () => screen.queryByRole("button", { name: "Edit" });

  it("is an icon-only minimal button, named Edit (#Q4509)", async ({
    expect,
  }) => {
    await mount("draft");
    const button = edit()!;
    expect(button.textContent).toBe("");
    // `size="icon"`, and no outline: `outlined` draws `border-border`.
    expect(button.className).toMatch(/\bsize-8\b/);
    expect(button.className).not.toMatch(/\bborder-border\b/);
  });

  it("says a blocked epic waits on its predecessor with a lock, not a caption (#Q4509)", async ({
    expect,
  }) => {
    await mount("draft", { dependsOnNumber: 4, dependsOnStatus: "ready" });
    const lock = screen.getByTestId("epic-blocked");
    expect(lock.getAttribute("aria-label")).toBe("Blocked by Epic 4");
    // The header's caption is gone; the aside's dependency link stays.
    for (const element of screen.queryAllByText("Blocked by Epic 4")) {
      expect(element.tagName).toBe("A");
    }

    fireEvent.focus(lock);
    fireEvent.mouseEnter(lock);
    const link = await screen.findByTestId("epic-blocked-link");
    expect(link.textContent).toBe("Open Epic 4");
    expect(link.getAttribute("href")).toMatch(/\/epics\/4$/);
    expect(screen.getByTestId("epic-blocked-card").textContent).toContain(
      "no quest of this epic can be accepted",
    );
  });

  it("draws no lock once the predecessor is completed", async ({ expect }) => {
    await mount("ready", { dependsOnNumber: 4, dependsOnStatus: "completed" });
    expect(screen.queryByTestId("epic-blocked")).toBeNull();
  });

  it.each(["draft", "ready"] as const)(
    "offers Edit on a %s epic",
    async (status) => {
      await mount(status);
      expect(edit()).not.toBeNull();
    },
  );

  it.each(["in_progress", "completed"] as const)(
    "does not offer Edit on an %s epic",
    async (status) => {
      await mount(status);
      expect(edit()).toBeNull();
    },
  );
});

/**
 * Marking the epic ready releases its drafts (#Q4373), so the page refreshes
 * what reads them, as the board does after the same write (#Q4375): the
 * quest reads and the sidebar's open-quest badge.
 */
class ReadyLinkProvider extends FakeLinkProvider {
  questReads = 0;
  counts = 0;
  statuses: string[] = [];

  // matches the real client's own loose virtual-action shape
  override client(): any {
    return virtualClientFake({
      ...super.client(),
      getQuests: async (request: { query: { status?: string } }) => {
        if (request.query.status !== "shelved") this.questReads += 1;
        return { content: [] };
      },
      setEpicStatus: async (request: {
        params: { id: number };
        body: { status: string };
      }) => {
        this.statuses.push(request.body.status);
        return { ...epicOf(request.params.id), status: request.body.status };
      },
      countOpenQuests: async () => {
        this.counts += 1;
        return { count: 7 };
      },
    });
  }
}

describe("ProjectEpic, marking it ready", () => {
  let alepha: Alepha | undefined;

  beforeAll(() => {
    setupJsdomMocks();
  });

  afterEach(async () => {
    await alepha?.stop();
    alepha = undefined;
  });

  it("reads the quests again and recounts the open-quest badge", async () => {
    alepha = Alepha.create()
      .with(AlephaLogger)
      .with(AlephaDateTime)
      .with({ provide: LinkProvider, use: ReadyLinkProvider })
      .with(AlephaReact)
      .with(AlephaReactRouter)
      .with(AlephaReactI18n)
      .with(EpicRoutes);
    alepha.inject(MemberFeedHub);
    alepha.inject(I18n);
    alepha.inject(PlanI18n);
    alepha.inject(ResourceTabRegistry);
    alepha.inject(WorkShell);
    alepha.inject(PinnedPromptsSlot);
    await alepha.start();
    await alepha.inject(I18nProvider).setLang("en");
    alepha.store.set(currentProjectAtom, projectFixture());
    const fake = alepha.inject(ReadyLinkProvider);

    render(
      <AlephaContext.Provider value={alepha}>
        <DialogProvider>
          <ProjectEpic epic={epicOf(5)} />
        </DialogProvider>
      </AlephaContext.Provider>,
    );
    await waitFor(() => expect(fake.questReads).toBe(1));

    fireEvent.click(
      await screen.findByRole("button", { name: "Mark as ready" }),
    );
    await screen.findByText("Mark this epic as ready?");
    const confirm = screen.getAllByRole("button", { name: "Mark as ready" });
    fireEvent.click(confirm[confirm.length - 1]!);

    await waitFor(() => expect(fake.statuses).toEqual(["ready"]));
    await waitFor(() => expect(fake.counts).toBe(1));
    await waitFor(() => expect(fake.questReads).toBe(2));
    expect(alepha.store.get(currentQuestCountAtom)?.count).toBe(7);
  });

  it("passes blockedPrompts for work-epic to PinnedPromptsButton only when the epic has an uncompleted predecessor (#Q5411)", async ({
    expect,
  }) => {
    const captured: Array<PinnedPromptItem | undefined> = [];
    alepha = Alepha.create()
      .with(AlephaLogger)
      .with(AlephaDateTime)
      .with({ provide: LinkProvider, use: ReadyLinkProvider })
      .with(AlephaReact)
      .with(AlephaReactRouter)
      .with(AlephaReactI18n)
      .with(EpicRoutes);
    alepha.inject(MemberFeedHub);
    alepha.inject(I18n);
    alepha.inject(PlanI18n);
    alepha.inject(ResourceTabRegistry);
    alepha.inject(WorkShell);
    alepha.inject(PinnedPromptsSlot).fill({
      Button: (props) => {
        captured.push(props.item);
        return <span data-testid="captured-pins" />;
      },
      usePins: () => ({ rowGroup: () => [], runs: () => [], dialog: null }),
    });
    await alepha.start();
    await alepha.inject(I18nProvider).setLang("en");
    alepha.store.set(currentProjectAtom, {
      ...projectFixture(),
      capabilities: [
        { key: "plan", options: {}, enabledAt: "2026-09-01T10:00:00.000Z" },
        { key: "prompts", options: {}, enabledAt: "2026-09-01T10:00:00.000Z" },
      ],
    } as never);

    const blockedEpic: EpicResource = {
      ...epicOf(218),
      status: "ready",
      dependsOn: 217,
      dependsOnNumber: 217,
      dependsOnStatus: "in_progress",
    };
    const { rerender } = render(
      <AlephaContext.Provider value={alepha}>
        <DialogProvider>
          <ProjectEpic epic={blockedEpic} />
        </DialogProvider>
      </AlephaContext.Provider>,
    );
    await screen.findByTestId("captured-pins");
    expect(captured.at(-1)).toEqual({
      type: "epic",
      value: "218",
      status: "ready",
      blockedPrompts: { "work-epic": "Blocked by Epic 217" },
    });

    const unblockedEpic: EpicResource = {
      ...blockedEpic,
      dependsOnStatus: "completed",
    };
    rerender(
      <AlephaContext.Provider value={alepha}>
        <DialogProvider>
          <ProjectEpic epic={unblockedEpic} />
        </DialogProvider>
      </AlephaContext.Provider>,
    );
    await waitFor(() =>
      expect(captured.at(-1)).toEqual({
        type: "epic",
        value: "218",
        status: "ready",
      }),
    );
  });
});
