import { DialogProvider } from "@alepha/ui";
import { projectFixture, virtualClientFake } from "@lore/core/testing";
import {
  currentProjectAtom,
  ElementReferenceRegistry,
  I18n,
  PinnedPromptsSlot,
} from "@lore/core/web";
import { PlanI18n } from "@lore/plan/web";
import { RememberI18n } from "@lore/remember/web";
import { ShipI18n } from "@lore/ship/web";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { Alepha, AlephaError } from "alepha";
import { AlephaDateTime } from "alepha/datetime";
import { AlephaLogger } from "alepha/logger";
import { AlephaContext, AlephaReact } from "alepha/react";
import { AlephaReactI18n, I18nProvider } from "alepha/react/i18n";
import { $page, AlephaReactRouter, ReactRouter } from "alepha/react/router";
import { LinkProvider } from "alepha/server/links";
import { setupJsdomMocks } from "alepha/testing/react";
import { afterEach, beforeAll, beforeEach, describe, it } from "vitest";

import type { RequirementOverview } from "../../../../api/schemas/requirementOverviewSchema.ts";
import type { RequirementResource } from "../../../../api/schemas/requirementResourceSchema.ts";
import type { RequirementRow } from "../../../../api/schemas/requirementRowSchema.ts";
import { PlanRequirementsI18n } from "../../services/PlanRequirementsI18n.ts";
import RequirementsPage from "../pages/RequirementsPage.tsx";
import RequirementDetail from "./RequirementDetail.tsx";
import RequirementSheet from "./RequirementSheet.tsx";
import RequirementsSourceChanged from "./RequirementsSourceChanged.tsx";

const aRequirement = (
  over: Partial<RequirementResource>,
): RequirementResource =>
  ({
    id: 1,
    projectId: 1,
    number: 5,
    statement: "The discount is visible before payment",
    description: "",
    type: "functional",
    priority: "must",
    chapter: "3. Promotions",
    paragraph: "3.2",
    criteria: [
      {
        useCaseId: 1,
        useCaseNumber: 7,
        useCaseTitle: "Promo",
        key: "C2",
        summary: "discount shown",
        method: "e2e",
      },
    ],
    coveringEpics: [{ id: 9, number: 5, title: "Promotions", releaseId: 3 }],
    personas: [{ number: 2, name: "Léa" }],
    targetRelease: { id: 3, number: 2, tag: "2.4.0", mode: "auto" },
    status: "covered",
    metricDays: [],
    createdAt: "2026-11-10T10:00:00.000Z",
    updatedAt: "2026-11-10T10:00:00.000Z",
    ...over,
  }) as RequirementResource;

const ROWS = [
  aRequirement({}),
  aRequirement({
    id: 2,
    number: 12,
    statement: "A replayed webhook never charges twice",
    chapter: "4. Payment",
    paragraph: "4.3",
    criteria: [],
    coveringEpics: [],
    targetRelease: { id: 4, number: 1, tag: "2.3.1", mode: "by_hand" },
    status: "not_covered",
    sourceChanged: true,
    sourceChangeKind: "edited",
  }),
];

const asRow = (it: RequirementResource): RequirementRow => ({
  ...it,
  group: it.chapter ?? "",
  useCases: it.criteria.map((c) => ({
    number: c.useCaseNumber,
    state: "never_run" as const,
  })),
  criteria: it.criteria.length,
  passed: 0,
});

const NO_COUNTS = {
  verified: 0,
  failing: 0,
  in_development: 0,
  covered: 0,
  not_covered: 0,
  no_data: 0,
};

const OVERVIEW: RequirementOverview = {
  total: 2,
  matching: 2,
  statuses: { ...NO_COUNTS, covered: 1, not_covered: 1 },
  groups: [
    {
      key: "3. Promotions",
      count: 1,
      statuses: { ...NO_COUNTS, covered: 1 },
      criteria: 1,
      passed: 0,
      epics: [{ number: 5, count: 1, status: "covered" }],
      personas: [{ number: 2, count: 1, status: "covered" }],
    },
    {
      key: "4. Payment",
      count: 1,
      statuses: { ...NO_COUNTS, not_covered: 1 },
      criteria: 0,
      passed: 0,
      epics: [{ number: 0, count: 1, status: "not_covered" }],
      personas: [{ number: 0, count: 1, status: "not_covered" }],
    },
  ],
  epics: [{ number: 5, title: "Promotions" }],
  personas: [{ number: 2, name: "Léa" }],
  sourceChanged: [
    { number: 12, statement: "A replayed webhook never charges twice" },
  ],
};

/**
 * The groups each rows request named.
 */
let rowsAsked: string[][] = [];

/**
 * What the overview answers, the small project's unless a test sets it.
 */
let overview: RequirementOverview = OVERVIEW;

/**
 * What the read of one requirement waits for, nothing unless a test sets it.
 */
let requirementRead: Promise<void> = Promise.resolve();

class FakeLinkProvider extends LinkProvider {
  // matches the real client's own loose virtual-action shape
  override client(): any {
    return virtualClientFake({
      getRequirementOverview: async () => overview,
      getRequirementRows: async (args: {
        body: { groups: Array<{ key: string }> };
      }) => {
        rowsAsked.push(args.body.groups.map((it) => it.key));
        return args.body.groups.map(({ key }) => {
          const rows = ROWS.filter((it) => it.chapter === key);
          return { key, total: rows.length, rows: rows.map(asRow) };
        });
      },
      getRequirementByNumber: async (args: { params: { number: number } }) => {
        await requirementRead;
        const found = ROWS.find((it) => it.number === args.params.number);
        if (!found) throw new AlephaError("No such requirement");
        return found;
      },
      getRequirementReleases: async () => [
        { id: 3, number: 2, tag: "2.4.0" },
        { id: 4, number: 1, tag: "2.3.1" },
      ],
    });
  }
}

class StubPages {
  projectRequirements = $page({
    name: "projectRequirements",
    path: "/:projectSlug/requirements",
    component: () => null,
  });
  projectRequirementsTestBook = $page({
    name: "projectRequirementsTestBook",
    path: "/:projectSlug/requirements/test-book",
    component: () => null,
  });
}

/**
 * The Requirements tab and its detail pane (#E153, #Q3769).
 */
describe("Requirements screens", () => {
  let alepha: Alepha | undefined;

  beforeAll(() => {
    setupJsdomMocks();
  });

  beforeEach(() => {
    rowsAsked = [];
    overview = OVERVIEW;
    requirementRead = Promise.resolve();
  });

  afterEach(async () => {
    await alepha?.stop();
    alepha = undefined;
  });

  const boot = async (permissions: string[]) => {
    alepha = Alepha.create()
      .with(AlephaLogger)
      .with(AlephaDateTime)
      .with({ provide: LinkProvider, use: FakeLinkProvider })
      .with(AlephaReact)
      .with(AlephaReactRouter)
      .with(AlephaReactI18n)
      .with(I18n)
      .with(PlanRequirementsI18n)
      .with(PlanI18n)
      .with(RememberI18n)
      .with(ShipI18n)
      .with(ElementReferenceRegistry)
      // Core's pins slot (#E175), read by the pages' robot button (#Q4412).
      .with(PinnedPromptsSlot)
      .with(StubPages);
    await alepha.start();
    await alepha.inject(I18nProvider).setLang("en");
    alepha.store.set(currentProjectAtom, {
      ...projectFixture({ capabilities: ["plan"] }),
      slug: "acme",
      permissions,
    } as never);
    return alepha;
  };

  it("groups the list by chapter, with release, verified by and status, and shows a collapsible dismissible source-changed banner", async ({
    expect,
  }) => {
    const app = await boot(["requirement:read", "requirement:write"]);
    render(
      <AlephaContext.Provider value={app}>
        <DialogProvider>
          <RequirementsPage />
        </DialogProvider>
      </AlephaContext.Provider>,
    );

    await screen.findByText("The discount is visible before payment");
    const table = screen.getByTestId("requirements-table");
    expect(table.textContent).toContain("3. Promotions");
    expect(table.textContent).toContain("4. Payment");
    expect(table.textContent).toContain("2.4.0 auto");
    expect(table.textContent).toContain("2.3.1 by hand");
    // How much verifies it, and how much of that passed: the pane names it.
    expect(table.textContent).toContain("1 use case");
    expect(table.textContent).toContain("0 / 1 passed");
    // A group says the worst it holds.
    expect(table.textContent).toContain("1 not covered");
    // Few enough to read at once: every chapter is open.
    expect(rowsAsked).toEqual([["3. Promotions", "4. Payment"]]);

    // Collapsed by default: single-line title + count, list hidden.
    const banner = screen.getByTestId("source-changed-banner");
    const toggle = screen.getByTestId("source-changed-toggle");
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(banner.textContent).toBe(
      "Specification changed1 requirement with an edited or removed specification section",
    );
    expect(screen.queryByTestId("source-changed-list")).toBeNull();

    // Expand to reveal affected requirements and click one to open its detail pane.
    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    const list = screen.getByTestId("source-changed-list");
    const items = [...list.querySelectorAll("li")].map((it) => it.textContent);
    expect(items).toEqual(["#S12 A replayed webhook never charges twice"]);

    fireEvent.click(list.querySelector("button")!);
    const detail = await screen.findByTestId("requirement-detail");
    expect(detail.textContent).toContain("#S12");
    expect(detail.textContent).toContain(
      "A replayed webhook never charges twice",
    );

    // Dismiss hides the banner for the current visit.
    fireEvent.click(
      banner.querySelector('button[aria-label="Close"]') as HTMLElement,
    );
    expect(screen.queryByTestId("source-changed-banner")).toBeNull();

    expect(
      screen.getByRole("button", { name: /New requirement/ }),
    ).toBeTruthy();
  });

  it("folds the chapters of a large project, and reads one when it opens (#E264)", async ({
    expect,
  }) => {
    overview = { ...OVERVIEW, total: 260, matching: 260 };
    const app = await boot(["requirement:read"]);
    render(
      <AlephaContext.Provider value={app}>
        <DialogProvider>
          <RequirementsPage />
        </DialogProvider>
      </AlephaContext.Provider>,
    );

    const payment = await screen.findByRole("button", { name: /4\. Payment/ });
    expect(payment.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryAllByTestId("requirement-row")).toHaveLength(0);
    expect(rowsAsked).toEqual([]);

    fireEvent.click(payment);
    await screen.findByText("A replayed webhook never charges twice");
    expect(screen.getAllByTestId("requirement-row")).toHaveLength(1);
    expect(rowsAsked).toEqual([["4. Payment"]]);

    // Folded and opened again: already read.
    fireEvent.click(payment);
    expect(screen.queryAllByTestId("requirement-row")).toHaveLength(0);
    fireEvent.click(payment);
    expect(screen.getAllByTestId("requirement-row")).toHaveLength(1);
    expect(rowsAsked).toEqual([["4. Payment"]]);
  });

  /**
   * Opens the page on `?requirement=<number>`, its read held until `answer`.
   */
  const openOn = async (number: number) => {
    let answer = () => {};
    requirementRead = new Promise((resolve) => {
      answer = resolve;
    });
    const app = await boot(["requirement:read"]);
    await app.inject(ReactRouter).push("/acme/requirements", {
      query: { requirement: String(number) },
    });
    render(
      <AlephaContext.Provider value={app}>
        <DialogProvider>
          <RequirementsPage />
        </DialogProvider>
      </AlephaContext.Provider>,
    );
    return answer;
  };

  it("holds the pane's place from the first render, until its requirement is read (#Q6537)", async ({
    expect,
  }) => {
    const answer = await openOn(12);
    // Nothing awaited since the render: the pane is there at once.
    const pane = screen
      .getByTestId("requirement-detail-skeleton")
      .closest("aside");
    expect(pane?.className).toContain("w-96");

    answer();
    const detail = await screen.findByTestId("requirement-detail");
    expect(detail.textContent).toContain("#S12");
    expect(screen.queryByTestId("requirement-detail-skeleton")).toBeNull();
    // The same pane, so its slide-in does not replay.
    expect(detail.closest("aside")).toBe(pane);
  });

  it("closes the pane of a requirement that does not exist (#Q6537)", async ({
    expect,
  }) => {
    const answer = await openOn(999);
    expect(screen.getByTestId("requirement-detail-skeleton")).toBeTruthy();

    answer();
    await waitFor(() =>
      expect(screen.queryByTestId("requirement-detail-skeleton")).toBeNull(),
    );
    expect(screen.queryByTestId("requirement-detail")).toBeNull();
    expect(screen.getByTestId("requirements-table")).toBeTruthy();
  });

  it("keeps the pane mounted from one requirement to the next, and closes it on one that cannot be read (#Q6537)", async ({
    expect,
  }) => {
    (await openOn(12))();
    const pane = (await screen.findByTestId("requirement-detail")).closest(
      "aside",
    );
    const goTo = async (number: number) =>
      await act(
        async () =>
          await alepha!.inject(ReactRouter).push("/acme/requirements", {
            query: { requirement: String(number) },
          }),
      );

    await goTo(5);
    await waitFor(() =>
      expect(screen.getByTestId("requirement-detail").textContent).toContain(
        "#S5",
      ),
    );
    expect(screen.getByTestId("requirement-detail").closest("aside")).toBe(
      pane,
    );

    await goTo(999);
    await waitFor(() =>
      expect(screen.queryByTestId("requirement-detail")).toBeNull(),
    );
    expect(screen.queryByTestId("requirement-detail-skeleton")).toBeNull();
  });

  it("pluralizes the source-changed summary when multiple requirements changed (#Q5594)", async ({
    expect,
  }) => {
    const app = await boot(["requirement:read"]);
    const selected: number[] = [];
    let dismissed = false;
    render(
      <AlephaContext.Provider value={app}>
        <DialogProvider>
          <RequirementsSourceChanged
            requirements={[
              ROWS[1],
              aRequirement({
                id: 3,
                number: 18,
                statement: "Refunds respect idempotency keys",
                sourceChanged: true,
                sourceChangeKind: "removed",
              }),
            ]}
            onSelect={(number) => selected.push(number)}
            onDismiss={() => {
              dismissed = true;
            }}
          />
        </DialogProvider>
      </AlephaContext.Provider>,
    );

    const banner = await screen.findByTestId("source-changed-banner");
    expect(banner.textContent).toBe(
      "Specification changed2 requirements with edited or removed specification sections",
    );
    expect(screen.queryByTestId("source-changed-list")).toBeNull();

    fireEvent.click(screen.getByTestId("source-changed-toggle"));
    const buttons = [
      ...screen.getByTestId("source-changed-list").querySelectorAll("button"),
    ];
    expect(buttons.map((it) => it.textContent)).toEqual([
      "#S12 A replayed webhook never charges twice",
      "#S18 Refunds respect idempotency keys",
    ]);

    fireEvent.click(buttons[1]);
    expect(selected).toEqual([18]);

    fireEvent.click(
      banner.querySelector('button[aria-label="Close"]') as HTMLElement,
    );
    expect(dismissed).toBe(true);
  });

  it("draws the detail pane: release note, criteria, personas, and no write for a viewer", async ({
    expect,
  }) => {
    const app = await boot(["requirement:read"]);
    render(
      <AlephaContext.Provider value={app}>
        <DialogProvider>
          <RequirementDetail
            requirement={ROWS[0]}
            releases={[{ id: 3, tag: "2.4.0" }]}
            onChange={() => {}}
            onEdit={() => {}}
            onDeleted={() => {}}
          />
        </DialogProvider>
      </AlephaContext.Provider>,
    );

    const pane = await screen.findByTestId("requirement-detail");
    expect(pane.textContent).toContain("§3.2");
    expect(pane.textContent).toContain("Léa");
    expect(screen.getByTestId("release-note").textContent).toContain("#E5");
    expect(pane.textContent).toContain("#U7 C2");
    expect(
      screen.queryByRole("button", { name: /Edit requirement/ }),
    ).toBeNull();
  });

  it("draws a metric requirement: its measure, value, since when and 14 days (#Q3773)", async ({
    expect,
  }) => {
    const app = await boot(["requirement:read"]);
    render(
      <AlephaContext.Provider value={app}>
        <DialogProvider>
          <RequirementDetail
            requirement={aRequirement({
              number: 15,
              statement: "Checkout paints fast",
              criteria: [],
              metric: {
                kind: "vital",
                vital: "lcp",
                path: "/checkout/*",
                app: "acme",
                threshold: 2500,
              },
              metricValue: 1800,
              metricStatus: "verified",
              metricStatusSince: "2026-11-10T10:00:00.000Z",
              metricEvaluatedAt: "2026-11-16T10:00:00.000Z",
              metricDays: [
                { day: "2026-11-15", value: 2500, status: "verified" },
                { day: "2026-11-16", value: 1800, status: "verified" },
              ],
              status: "verified",
            })}
            releases={[{ id: 3, tag: "2.4.0" }]}
            onChange={() => {}}
            onEdit={() => {}}
            onDeleted={() => {}}
          />
        </DialogProvider>
      </AlephaContext.Provider>,
    );

    const card = await screen.findByTestId("requirement-metric");
    expect(card.textContent).toContain(
      "LCP · p75 · /checkout/* · acme production · ≤ 2500 ms",
    );
    expect(card.textContent).toContain("1800 ms");
    expect(card.textContent).toContain("Verified");
    expect(card.textContent).toContain("Needs an app built with Alepha");
    expect(
      screen.getByTestId("metric-sparkline").querySelectorAll("circle"),
    ).toHaveLength(2);
  });

  it.for([
    ["vital", true],
    ["api", true],
    ["availability", false],
    ["latency", false],
  ] as const)(
    "says a measure needs an app built with Alepha when it reads the sigil: %s (#Q6554)",
    async ([kind, needed], { expect }) => {
      const app = await boot(["requirement:read", "requirement:write"]);
      const i18n = app.inject(I18nProvider);
      const requirement = aRequirement({
        criteria: [],
        metric: { kind, threshold: 99 },
        status: "no_data",
      });
      const view = render(
        <AlephaContext.Provider value={app}>
          <DialogProvider>
            <RequirementDetail
              requirement={requirement}
              releases={[]}
              onChange={() => {}}
              onEdit={() => {}}
              onDeleted={() => {}}
            />
            <RequirementSheet
              projectId={1}
              requirement={requirement}
              open
              onOpenChange={() => {}}
              onSubmit={() => {}}
            />
          </DialogProvider>
        </AlephaContext.Provider>,
      );
      const pane = await screen.findByTestId("requirement-metric");
      const form = await screen.findByTestId("metric-fields");
      const expectSentence = (sentence: string) => {
        for (const place of [pane, form]) {
          if (needed) expect(place.textContent).toContain(sentence);
          else expect(place.textContent).not.toContain("Alepha");
        }
      };

      expectSentence(
        "Needs an app built with Alepha: the measure is read from its sigil.",
      );
      try {
        await act(() => i18n.setLang("fr"));
        await waitFor(() =>
          expect(pane.textContent).toContain("Vérifiée par une métrique"),
        );
        expectSentence(
          "Nécessite une app construite avec Alepha : la mesure est lue depuis son sigil.",
        );
      } finally {
        await act(() => i18n.setLang("en"));
        view.unmount();
      }
    },
  );
});
