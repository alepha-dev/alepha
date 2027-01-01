import { DialogProvider, Toaster } from "@alepha/ui";
import { ActionErrorToaster } from "@alepha/ui/shell";
import {
  act,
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
import { StrictMode } from "react";
import { afterEach, beforeAll, describe, expect, it } from "vitest";

import type { DashboardCardResource } from "../../../../../api/schemas/dashboardCardResourceSchema.ts";
import { DashboardMetricCatalog } from "../../../../../api/schemas/DashboardMetricCatalog.ts";
import { projectFixture } from "../../../../../testing/projectFixture.ts";
import { currentProjectAtom } from "../../../atoms/currentProjectAtom.ts";
import { projectDashboardAtom } from "../../../atoms/projectDashboardAtom.ts";
import { DashboardPickerRegistry } from "../../../registries/DashboardPickerRegistry.ts";
import { I18n } from "../../../services/I18n.ts";
import ProjectDashboard from "./ProjectDashboard.tsx";

/**
 * A value stream the spec feeds event by event, and ends when it says.
 */
const channel = () => {
  const queue: unknown[] = [];
  let wake: (() => void) | undefined;
  let closed = false;
  let failure: Error | undefined;
  return {
    push(event: unknown) {
      queue.push(event);
      wake?.();
    },
    end() {
      closed = true;
      wake?.();
    },
    fail(error: Error) {
      failure = error;
      wake?.();
    },
    async *events() {
      for (;;) {
        if (failure) throw failure;
        if (queue.length > 0) {
          yield queue.shift();
          continue;
        }
        if (closed) return;
        await new Promise<void>((resolve) => {
          wake = resolve;
        });
        wake = undefined;
      }
    },
  };
};

/**
 * Answers the board's resolve, and refuses the reorder.
 */
class FakeLinkProvider extends LinkProvider {
  calls: string[] = [];
  /**
   * What an action answers in place of its default, by name.
   */
  answers: Record<string, unknown> = {};
  /**
   * What the value stream sends (#Q5144): by default, `done` at once.
   */
  stream: () => AsyncIterable<unknown> = async function* () {
    yield { type: "done", refreshedAt: "2026-09-14T10:00:00.000Z" };
  };
  /**
   * The signal each stream was opened with, in order.
   */
  streamSignals: AbortSignal[] = [];

  // matches the real client's own loose virtual-action shape
  override client(): any {
    return new Proxy({} as Record<string, unknown>, {
      get: (_target, name: string) =>
        Object.assign(
          async (_args: unknown, options?: { request?: RequestInit }) => {
            this.calls.push(name);
            if (name === "streamProjectDashboardValues") {
              if (options?.request?.signal) {
                this.streamSignals.push(options.request.signal);
              }
              return this.stream();
            }
            if (name in this.answers) return this.answers[name];
            if (name === "reorderProjectDashboardCards") {
              throw new Error("The board order could not be saved (spec)");
            }
            if (name === "getProjectDashboard") {
              return { computed: false, cards: [], values: [] };
            }
            if (name === "resolveProjectDashboardCards") {
              return { values: [], refreshedAt: "2026-09-14T10:00:00.000Z" };
            }
            return {};
          },
          { can: () => true },
        ),
    });
  }
}

const card = (id: number): DashboardCardResource =>
  ({
    id,
    metric: "activeQuests",
    scope: { kind: "all" },
    filters: {},
    size: 1,
    position: id,
  }) as unknown as DashboardCardResource;

/**
 * A reorder on the project board is a `useAction` that is quiet on purpose
 * (#E59, #Q2330): a refused order keeps the new order on screen and does not
 * toast, while the refusal still reaches error reporting.
 */
/**
 * The page the bar's history icon links to (#Q6830).
 */
class Routes {
  projectActivity = $page({
    name: "projectActivity",
    path: "/:projectSlug/activity",
    component: () => null,
  });
}

describe("ProjectDashboard", () => {
  let alepha: Alepha | undefined;

  beforeAll(() => {
    setupJsdomMocks();
  });

  afterEach(async () => {
    await alepha?.stop();
    alepha = undefined;
  });

  it("keeps a refused reorder on screen, and does not toast it", async () => {
    alepha = Alepha.create()
      .with(AlephaLogger)
      .with(AlephaDateTime)
      .with({ provide: LinkProvider, use: FakeLinkProvider })
      .with(AlephaReact)
      .with(AlephaReactRouter)
      .with(AlephaReactI18n);
    alepha.inject(I18n);
    alepha.inject(Routes);
    alepha.inject(DashboardMetricCatalog);
    // The pickers Work and Deploy register (#E75, #Q2624); none open here.
    alepha.inject(DashboardPickerRegistry);
    await alepha.start();
    await alepha.inject(I18nProvider).setLang("en");
    const project = projectFixture();
    alepha.store.set(currentProjectAtom, project);
    // As the route loader leaves it: the layout, values to stream in.
    alepha.store.set(projectDashboardAtom, {
      projectId: project.id,
      cards: [card(1), card(2)],
    });
    const fake = alepha.inject(FakeLinkProvider);

    render(
      <AlephaContext.Provider value={alepha}>
        <DialogProvider>
          <Toaster visibleToasts={20} />
          <ActionErrorToaster />
          <ProjectDashboard />
        </DialogProvider>
      </AlephaContext.Provider>,
    );

    const tiles = await screen.findAllByTestId("dashboard-card");
    expect(tiles).toHaveLength(2);
    fireEvent.dragStart(tiles[1]);
    fireEvent.drop(tiles[0]);

    await waitFor(() =>
      expect(fake.calls).toContain("reorderProjectDashboardCards"),
    );
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(
      alepha.store.get(projectDashboardAtom).cards.map((it) => it.id),
    ).toEqual([2, 1]);
    expect(
      screen.queryByText("The board order could not be saved (spec)"),
    ).toBeNull();
  });
  it("keeps a tile with nothing to show on the board for a reader, with its message, and hides only noAccess (#Q4402)", async () => {
    alepha = Alepha.create()
      .with(AlephaLogger)
      .with(AlephaDateTime)
      .with({ provide: LinkProvider, use: FakeLinkProvider })
      .with(AlephaReact)
      .with(AlephaReactRouter)
      .with(AlephaReactI18n);
    alepha.inject(I18n);
    alepha.inject(Routes);
    alepha.inject(DashboardMetricCatalog);
    alepha.inject(DashboardPickerRegistry);
    await alepha.start();
    await alepha.inject(I18nProvider).setLang("en");
    const project = projectFixture();
    const values = [
      { cardId: 1, ok: true, value: 3, detail: {}, scopeNames: [] },
      { cardId: 2, ok: true, empty: "noJobs", detail: {}, scopeNames: [] },
      { cardId: 3, ok: true, empty: "noAccess", detail: {}, scopeNames: [] },
    ];
    const board = {
      projectId: project.id,
      cards: [card(1), card(2), card(3)],
      values,
    };
    const links = alepha.inject(LinkProvider) as FakeLinkProvider;
    links.answers = {
      getProjectDashboard: { computed: false, ...board },
      resolveProjectDashboardCards: {
        values,
        refreshedAt: "2026-09-14T10:00:00.000Z",
      },
    };
    alepha.store.set(currentProjectAtom, project);
    alepha.store.set(projectDashboardAtom, board as never);

    render(
      <AlephaContext.Provider value={alepha}>
        <DialogProvider>
          <ProjectDashboard />
        </DialogProvider>
      </AlephaContext.Provider>,
    );

    await waitFor(() =>
      expect(screen.getAllByTestId("dashboard-card")).toHaveLength(2),
    );
    const empty = screen.getByTestId("tile-empty");
    expect(empty.dataset.reason).toBe("noJobs");
    expect(empty.textContent).toBe("Nothing running right now.");
    expect(empty.querySelector("svg")).not.toBeNull();
    // The card keeps its normal look: no dashed, dimmed slot.
    const tile = empty.closest('[data-testid="dashboard-card"]') as HTMLElement;
    expect(tile.className).not.toContain("border-dashed");
  });
  it("shows a skeleton, not the empty state, until the board is read", async () => {
    alepha = Alepha.create()
      .with(AlephaLogger)
      .with(AlephaDateTime)
      .with({ provide: LinkProvider, use: FakeLinkProvider })
      .with(AlephaReact)
      .with(AlephaReactRouter)
      .with(AlephaReactI18n);
    alepha.inject(I18n);
    alepha.inject(Routes);
    alepha.inject(DashboardMetricCatalog);
    alepha.inject(DashboardPickerRegistry);
    await alepha.start();
    await alepha.inject(I18nProvider).setLang("en");
    // The atom holds no board for this project yet: the read is in flight.
    alepha.store.set(currentProjectAtom, projectFixture());

    render(
      <AlephaContext.Provider value={alepha}>
        <DialogProvider>
          <ProjectDashboard />
        </DialogProvider>
      </AlephaContext.Provider>,
    );

    // ⚠️ Every open used to flash the centred Add card here.
    expect(screen.getByTestId("dashboard-loading")).toBeTruthy();
    expect(screen.queryByTestId("dashboard-empty")).toBeNull();
    // The read answers no cards: now, and only now, the empty state.
    expect(await screen.findByTestId("dashboard-empty")).toBeTruthy();
    expect(screen.queryByTestId("dashboard-loading")).toBeNull();
  });
  /**
   * No Customize step (#Q3675): the computed board offers Edit and Add card
   * like a stored one, and Edit stores it first, in one write, then opens
   * edit mode on the stored copy.
   */
  it("offers Edit and Add card on a computed board, and stores it on Edit", async () => {
    alepha = Alepha.create()
      .with(AlephaLogger)
      .with(AlephaDateTime)
      .with({ provide: LinkProvider, use: FakeLinkProvider })
      .with(AlephaReact)
      .with(AlephaReactRouter)
      .with(AlephaReactI18n);
    alepha.inject(I18n);
    alepha.inject(Routes);
    alepha.inject(DashboardMetricCatalog);
    alepha.inject(DashboardPickerRegistry);
    await alepha.start();
    await alepha.inject(I18nProvider).setLang("en");
    const project = projectFixture();
    const computedBoard = {
      projectId: project.id,
      computed: true,
      cards: [{ ...card(-1), slot: "flow" }],
      values: [{ cardId: -1, ok: true, value: 4, detail: {}, scopeNames: [] }],
    };
    const links = alepha.inject(LinkProvider) as FakeLinkProvider;
    links.answers = {
      getProjectDashboard: computedBoard,
      customizeProjectDashboard: { cards: [card(7)] },
    };
    alepha.store.set(currentProjectAtom, project);
    alepha.store.set(projectDashboardAtom, computedBoard);

    render(
      <AlephaContext.Provider value={alepha}>
        <DialogProvider>
          <ProjectDashboard />
        </DialogProvider>
      </AlephaContext.Provider>,
    );

    const tile = await screen.findByTestId("dashboard-card");
    expect(tile.dataset.slot).toBe("flow");
    // Not stored yet: no card menu, and the header says so for tests.
    expect(screen.queryByLabelText("Card options")).toBeNull();
    expect(screen.getByTestId("dashboard-header").dataset.computed).toBe(
      "true",
    );
    expect(screen.queryByTestId("dashboard-customize")).toBeNull();
    // Icon buttons (#Q4442): the label is the accessible name, not text.
    const add = screen.getByTestId("dashboard-add");
    expect(add.getAttribute("aria-label")).toBe("Add card");
    expect(add.textContent).toBe("");
    const edit = screen.getByTestId("dashboard-edit");
    expect(edit.getAttribute("aria-label")).toBe("Edit");
    expect(links.calls).not.toContain("customizeProjectDashboard");

    // Once the stored copy is on screen, reads answer it.
    links.answers.getProjectDashboard = {
      computed: false,
      cards: [card(7)],
      values: [],
    };
    fireEvent.click(edit);

    await waitFor(() =>
      expect(links.calls).toContain("customizeProjectDashboard"),
    );
    await waitFor(() =>
      expect(
        screen.getByTestId("dashboard-edit").getAttribute("aria-pressed"),
      ).toBe("true"),
    );
    expect(
      screen.getByTestId("dashboard-edit").getAttribute("aria-label"),
    ).toBe("Save");
    expect(
      links.calls.filter((it) => it === "customizeProjectDashboard"),
    ).toHaveLength(1);
  });
  it("renders an archived project's notice and loads no board", async () => {
    alepha = Alepha.create()
      .with(AlephaLogger)
      .with(AlephaDateTime)
      .with({ provide: LinkProvider, use: FakeLinkProvider })
      .with(AlephaReact)
      .with(AlephaReactRouter)
      .with(AlephaReactI18n);
    alepha.inject(I18n);
    alepha.inject(Routes);
    alepha.inject(DashboardMetricCatalog);
    alepha.inject(DashboardPickerRegistry);
    await alepha.start();
    await alepha.inject(I18nProvider).setLang("en");
    const project = {
      ...projectFixture(),
      archivedAt: "2026-09-01T00:00:00.000Z",
      // No Knowledge and no Work: the notice has nowhere to link, and this
      // spec registers neither router. The link is the e2e's.
      capabilities: [],
    };
    alepha.store.set(currentProjectAtom, project);
    const fake = alepha.inject(FakeLinkProvider);

    render(
      <AlephaContext.Provider value={alepha}>
        <DialogProvider>
          <ProjectDashboard />
        </DialogProvider>
      </AlephaContext.Provider>,
    );

    expect(await screen.findByTestId("dashboard-archived")).toBeTruthy();
    expect(screen.queryByTestId("dashboard-card")).toBeNull();
    // Rendered, never redirected (#Q2662), and nothing to resolve.
    expect(fake.calls).not.toContain("getProjectDashboard");
  });
  /**
   * The board paints at once and each tile fills as its metric resolves
   * (#Q5144): one slow metric holds its own tile, never the page.
   */
  describe("streamed values", () => {
    const boot = async () => {
      const app = Alepha.create()
        .with(AlephaLogger)
        .with(AlephaDateTime)
        .with({ provide: LinkProvider, use: FakeLinkProvider })
        .with(AlephaReact)
        .with(AlephaReactRouter)
        .with(AlephaReactI18n);
      app.inject(I18n);
      app.inject(Routes);
      app.inject(DashboardMetricCatalog);
      app.inject(DashboardPickerRegistry);
      await app.start();
      await app.inject(I18nProvider).setLang("en");
      alepha = app;
      const links = app.inject(LinkProvider) as FakeLinkProvider;
      const values = channel();
      links.stream = () => values.events();
      return { app, links, values };
    };

    const mount = (app: Alepha) =>
      render(
        <AlephaContext.Provider value={app}>
          <DialogProvider>
            <ProjectDashboard />
          </DialogProvider>
        </AlephaContext.Provider>,
      );

    const value = (cardId: number, n: number) => ({
      cardId,
      ok: true,
      value: n,
      detail: {},
      scopeNames: [],
    });

    it("paints the stored board at once, then fills a fast tile before a slow one", async () => {
      const { app, links, values } = await boot();
      const project = projectFixture();
      app.store.set(currentProjectAtom, project);
      // As the route loader leaves it: the layout, no value read.
      app.store.set(projectDashboardAtom, {
        projectId: project.id,
        dashboardKey: "",
        computed: false,
        cards: [card(1), card(2)],
      });

      mount(app);

      const tiles = await screen.findAllByTestId("dashboard-card");
      expect(tiles).toHaveLength(2);
      // The loader laid it out: no second layout read.
      expect(links.calls).not.toContain("getProjectDashboard");

      values.push({ type: "values", values: [value(2, 42)] });
      await waitFor(() => expect(tiles[1]!.textContent).toContain("42"));
      expect(tiles[0]!.textContent).not.toContain("17");

      values.push({ type: "values", values: [value(1, 17)] });
      values.push({ type: "done", refreshedAt: "2026-09-14T10:00:00.000Z" });
      values.end();
      await waitFor(() => expect(tiles[0]!.textContent).toContain("17"));
    });

    it("reads no second layout when React mounts the page twice (#Q5183)", async () => {
      const { app, links, values } = await boot();
      const project = projectFixture();
      app.store.set(currentProjectAtom, project);
      app.store.set(projectDashboardAtom, {
        projectId: project.id,
        dashboardKey: "",
        computed: false,
        cards: [card(1)],
      });

      // StrictMode runs the load, aborts it on the simulated unmount, and
      // runs it again: the aborted run must send nothing.
      render(
        <StrictMode>
          <AlephaContext.Provider value={app}>
            <DialogProvider>
              <ProjectDashboard />
            </DialogProvider>
          </AlephaContext.Provider>
        </StrictMode>,
      );

      expect(await screen.findAllByTestId("dashboard-card")).toHaveLength(1);
      values.push({ type: "values", values: [value(1, 5)] });
      values.end();
      await waitFor(() =>
        expect(screen.getByTestId("dashboard-card").textContent).toContain("5"),
      );
      expect(links.calls).not.toContain("getProjectDashboard");
    });

    it("reserves the header bar above dashboard-page during initial stored-dashboard loading (#Q5633)", async () => {
      const { app, links, values } = await boot();
      const project = projectFixture();
      let resolveLayout!: (layout: {
        computed: boolean;
        cards: ReturnType<typeof card>[];
      }) => void;
      links.answers.getProjectDashboard = new Promise((resolve) => {
        resolveLayout = resolve;
      });
      app.store.set(currentProjectAtom, project);

      mount(app);

      // Before `loadProjectDashboard` resolves (`!mine`), the 45px header bar
      // placeholder sits ABOVE `dashboard-page` (outside `dashboard-page`) so
      // mounting `ProjectDashboardHeader` never shifts the grid downward.
      const loadingHeader = screen.getByTestId("dashboard-header-loading");
      const dashboardPage = screen.getByTestId("dashboard-page");
      expect(loadingHeader.nextElementSibling).toBe(dashboardPage);
      expect(dashboardPage.contains(loadingHeader)).toBe(false);
      expect(screen.getByTestId("dashboard-loading")).toBeTruthy();

      resolveLayout({
        computed: false,
        cards: [card(1)],
      });
      values.push({ type: "values", values: [value(1, 7)] });
      values.push({ type: "done", refreshedAt: "2026-09-14T10:00:00.000Z" });
      values.end();

      const cards = await screen.findAllByTestId("dashboard-card");
      expect(cards).toHaveLength(1);
      expect(screen.queryByTestId("dashboard-header-loading")).toBeNull();
      const header = screen.getByTestId("dashboard-header");
      expect(header.nextElementSibling).toBe(dashboardPage);
    });

    it("keeps the header bar mounted and commits computed slots stably without mid-stream reflows (#Q5633)", async () => {
      const { app, values } = await boot();
      const project = projectFixture();
      app.store.set(currentProjectAtom, project);
      app.store.set(projectDashboardAtom, {
        projectId: project.id,
        dashboardKey: "",
        computed: true,
        cards: [],
      });

      mount(app);

      // Once layout is known (`mine === true`), `ProjectDashboardHeader` stays
      // mounted above `dashboard-page` while `ProjectDashboardLoading` fills
      // the grid tracks so header controls never unmount during streaming.
      const dashboardPage = screen.getByTestId("dashboard-page");
      expect(screen.queryByTestId("dashboard-header-loading")).toBeNull();
      expect(screen.getByTestId("dashboard-header").nextElementSibling).toBe(
        dashboardPage,
      );
      expect(screen.getByTestId("dashboard-loading")).toBeTruthy();

      // Naming slots keeps the static loading state (no mid-stream skeleton
      // count change or reflow).
      values.push({ type: "slots", slots: ["headline", "flow", "plan"] });
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(screen.getByTestId("dashboard-loading")).toBeTruthy();
      expect(screen.queryByTestId("dashboard-empty")).toBeNull();
      expect(screen.queryAllByTestId("dashboard-card")).toHaveLength(0);

      // Out-of-order multi-span decision (`plan` before `headline` and `flow`)
      // is staged rather than painted ahead of undecided earlier slots.
      values.push({
        type: "decisions",
        decisions: [
          {
            slot: "plan",
            card: { ...card(-3), size: 2, height: 2, slot: "plan" },
            value: value(-3, 14),
          },
        ],
      });
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(screen.getByTestId("dashboard-loading")).toBeTruthy();
      expect(screen.queryAllByTestId("dashboard-card")).toHaveLength(0);

      // Remaining slots settle (`headline` kept 2x1, `flow` dropped): all kept
      // cards commit atomically in slot reading order (`headline`, then `plan`).
      values.push({
        type: "decisions",
        decisions: [
          {
            slot: "headline",
            card: { ...card(-1), size: 2, height: 1, slot: "headline" },
            value: value(-1, 5),
          },
          { slot: "flow" },
        ],
      });
      values.push({ type: "done", refreshedAt: "2026-09-14T10:00:00.000Z" });
      values.end();

      const cards = await screen.findAllByTestId("dashboard-card");
      expect(cards.map((it) => it.dataset.slot)).toEqual(["headline", "plan"]);
      expect(screen.queryByTestId("dashboard-loading")).toBeNull();
      const header = screen.getByTestId("dashboard-header");
      expect(header.nextElementSibling).toBe(dashboardPage);
    });

    it("commits staged computed slots when the stream closes without a done event (#Q5633)", async () => {
      const { app, values } = await boot();
      const project = projectFixture();
      app.store.set(currentProjectAtom, project);
      app.store.set(projectDashboardAtom, {
        projectId: project.id,
        dashboardKey: "",
        computed: true,
        cards: [],
      });

      mount(app);

      values.push({ type: "slots", slots: ["headline", "plan"] });
      values.push({
        type: "decisions",
        decisions: [
          {
            slot: "headline",
            card: { ...card(-1), size: 2, height: 1, slot: "headline" },
            value: value(-1, 5),
          },
        ],
      });
      // Stream ends cleanly without resolving `plan` or sending `done`.
      values.end();

      const cards = await screen.findAllByTestId("dashboard-card");
      expect(cards.map((it) => it.dataset.slot)).toEqual(["headline"]);
      expect(screen.queryByTestId("dashboard-loading")).toBeNull();
    });

    it("drops the stream of a project left before its tiles loaded", async () => {
      const { app, links, values } = await boot();
      // The second project's stream is its own, and never ends here.
      let opens = 0;
      links.stream = () => (opens++ === 0 ? values : channel()).events();
      const first = projectFixture();
      const second = { ...projectFixture(), id: first.id + 1 };
      app.store.set(currentProjectAtom, first);
      app.store.set(projectDashboardAtom, {
        projectId: first.id,
        dashboardKey: "",
        computed: false,
        cards: [card(1)],
      });
      mount(app);
      await waitFor(() => expect(links.streamSignals).toHaveLength(1));

      // The reader opens another project before the first one's tiles load.
      links.answers.getProjectDashboard = {
        computed: false,
        cards: [card(5)],
        values: [],
      };
      act(() => {
        app.store.set(currentProjectAtom, second);
      });

      await waitFor(() => expect(links.streamSignals[0]!.aborted).toBe(true));
      values.push({ type: "values", values: [value(1, 99)] });
      await new Promise((resolve) => setTimeout(resolve, 50));
      const held = app.store.get(projectDashboardAtom);
      expect(held.projectId).toBe(second.id);
      expect(held.values?.some((it) => it.cardId === 1) ?? false).toBe(false);
    });

    it("shows a tile failed rather than loading forever when the stream breaks", async () => {
      const { app, values } = await boot();
      const project = projectFixture();
      app.store.set(currentProjectAtom, project);
      app.store.set(projectDashboardAtom, {
        projectId: project.id,
        dashboardKey: "",
        computed: false,
        cards: [card(1), card(2)],
      });

      mount(app);
      const tiles = await screen.findAllByTestId("dashboard-card");
      values.push({ type: "values", values: [value(1, 17)] });
      await waitFor(() => expect(tiles[0]!.textContent).toContain("17"));
      values.fail(new Error("The stream broke (spec)"));

      await waitFor(() =>
        expect(
          app.store
            .get(projectDashboardAtom)
            .values?.find((it) => it.cardId === 2)?.ok,
        ).toBe(false),
      );
      expect(tiles[0]!.textContent).toContain("17");
    });

    it("applies drag-to-resize optimistically in the same frame without refetching values and rolls back only that card on failure (#Q5640)", async () => {
      const { app, links, values } = await boot();
      const project = projectFixture();
      app.store.set(currentProjectAtom, project);
      app.store.set(projectDashboardAtom, {
        projectId: project.id,
        dashboardKey: "",
        computed: false,
        cards: [card(1), card(2)],
      });

      let resolveUpdate: ((value: unknown) => void) | undefined;
      let rejectUpdate: ((reason: Error) => void) | undefined;
      let nextMode: "resolve" | "reject" = "resolve";
      const originalClient = links.client.bind(links);
      links.client = () => {
        const proxy = originalClient();
        return new Proxy(proxy, {
          get: (target, prop: string) => {
            if (prop === "updateProjectDashboardCard") {
              return Object.assign(
                async (args: { body: { size: number; height: number } }) => {
                  links.calls.push(prop);
                  return await new Promise((resolve, reject) => {
                    if (nextMode === "resolve") {
                      resolveUpdate = () =>
                        resolve({
                          ...card(1),
                          size: args.body.size,
                          height: args.body.height,
                        });
                    } else {
                      rejectUpdate = reject;
                    }
                  });
                },
                { can: () => true },
              );
            }
            return target[prop];
          },
        });
      };

      mount(app);
      const tiles = await screen.findAllByTestId("dashboard-card");
      const tile = tiles[0]!;
      values.push({ type: "values", values: [value(1, 42), value(2, 7)] });
      values.push({ type: "done", refreshedAt: "2026-09-14T10:00:00.000Z" });
      values.end();
      await waitFor(() => expect(tile.textContent).toContain("42"));

      // Enter edit mode.
      fireEvent.click(screen.getByTestId("dashboard-edit"));
      const bottomHandle = (
        await screen.findAllByTestId("dashboard-card-resize-bottom")
      )[0]!;
      const streamCallsBefore = links.calls.filter(
        (name) => name === "streamProjectDashboardValues",
      ).length;

      // Drag bottom edge down one row.
      fireEvent.pointerDown(bottomHandle, {
        pointerId: 1,
        button: 0,
        clientX: 100,
        clientY: 168,
      });
      fireEvent.pointerMove(bottomHandle, {
        pointerId: 1,
        clientX: 100,
        clientY: 350,
      });
      fireEvent.pointerUp(bottomHandle, {
        pointerId: 1,
        clientX: 100,
        clientY: 350,
      });

      // Optimistically updated synchronously on release (zero snap-back frame),
      // without refetching values.
      expect(app.store.get(projectDashboardAtom).cards[0]?.height).toBe(2);
      expect(tile.style.getPropertyValue("--tile-rows")).toBe("2");
      expect(tile.textContent).toContain("42");
      expect(links.calls).toContain("updateProjectDashboardCard");
      expect(links.calls).not.toContain("getProjectDashboard");
      expect(
        links.calls.filter((name) => name === "streamProjectDashboardValues"),
      ).toHaveLength(streamCallsBefore);

      // Complete server write.
      act(() => {
        resolveUpdate?.(undefined);
      });
      await waitFor(() =>
        expect(bottomHandle.className).not.toContain("pointer-events-none"),
      );
      expect(app.store.get(projectDashboardAtom).cards[0]?.height).toBe(2);

      // Failed resize rolls back only card 1's dimensions without clobbering
      // a concurrent reorder of the board.
      nextMode = "reject";
      fireEvent.pointerDown(bottomHandle, {
        pointerId: 2,
        button: 0,
        clientX: 100,
        clientY: 350,
      });
      fireEvent.pointerMove(bottomHandle, {
        pointerId: 2,
        clientX: 100,
        clientY: 160,
      });
      fireEvent.pointerUp(bottomHandle, {
        pointerId: 2,
        clientX: 100,
        clientY: 160,
      });

      expect(
        app.store.get(projectDashboardAtom).cards.find((it) => it.id === 1)
          ?.height,
      ).toBe(1);

      // Concurrent reorder while resize is still in flight.
      const reorderedTiles = screen.getAllByTestId("dashboard-card");
      fireEvent.dragStart(reorderedTiles[1]!);
      fireEvent.drop(reorderedTiles[0]!);
      await waitFor(() =>
        expect(
          app.store.get(projectDashboardAtom).cards.map((it) => it.id),
        ).toEqual([2, 1]),
      );

      act(() => {
        rejectUpdate?.(new Error("Resize failed (spec)"));
      });
      await waitFor(() =>
        expect(
          app.store.get(projectDashboardAtom).cards.find((it) => it.id === 1)
            ?.height,
        ).toBe(2),
      );
      expect(
        app.store.get(projectDashboardAtom).cards.map((it) => it.id),
      ).toEqual([2, 1]);
    });
  });
});
