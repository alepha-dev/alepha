import { DialogProvider } from "@alepha/ui";
import { projectFixture, virtualClientFake } from "@lore/core/testing";
import {
  currentProjectAtom,
  I18n,
  ElementReferenceRegistry,
  PinnedPromptsSlot,
} from "@lore/core/web";
import { PlanI18n } from "@lore/plan/web";
import { RememberI18n } from "@lore/remember/web";
import { ShipI18n } from "@lore/ship/web";
import {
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
import { AlephaReactRouter } from "alepha/react/router";
import { LinkProvider } from "alepha/server/links";
import { setupJsdomMocks } from "alepha/testing/react";
import { afterEach, beforeAll, beforeEach, describe, it } from "vitest";

import { readinessOf } from "../../../../api/requirementReadiness.ts";
import type { RequirementCoverage } from "../../../../api/schemas/requirementCoverageSchema.ts";
import type { RequirementOverview } from "../../../../api/schemas/requirementOverviewSchema.ts";
import type { RequirementResource } from "../../../../api/schemas/requirementResourceSchema.ts";
import type { RequirementRow } from "../../../../api/schemas/requirementRowSchema.ts";
import { PlanRequirementsI18n } from "../../services/PlanRequirementsI18n.ts";
import CoverageGaps from "./CoverageGaps.tsx";
import ReadinessBanner from "./ReadinessBanner.tsx";
import TraceabilityMatrix from "./TraceabilityMatrix.tsx";

const REQUIREMENTS = [
  {
    id: 1,
    number: 5,
    statement: "The discount is visible",
    priority: "must",
    status: "failing",
    criteria: [{ useCaseNumber: 7, key: "C2", result: "failed" }],
    coveringEpics: [{ id: 9, number: 5, title: "Promotions" }],
    metricDays: [],
  },
  {
    id: 2,
    number: 11,
    statement: "The discounted amount is sent",
    priority: "must",
    status: "verified",
    criteria: [{ useCaseNumber: 8, key: "C1", result: "passed" }],
    coveringEpics: [{ id: 9, number: 5, title: "Promotions" }],
    metricDays: [],
  },
  {
    id: 3,
    number: 18,
    statement: "The shop answers",
    priority: "should",
    status: "verified",
    criteria: [],
    coveringEpics: [],
    metric: { kind: "availability", threshold: 99.9 },
    metricValue: 99.97,
    metricStatus: "verified",
    metricDays: [],
  },
] as unknown as RequirementResource[];

const STATUSES = {
  verified: 0,
  failing: 0,
  in_development: 0,
  covered: 0,
  not_covered: 0,
  no_data: 0,
};

const OVERVIEW: RequirementOverview = {
  total: 3,
  matching: 3,
  statuses: { ...STATUSES, failing: 1, verified: 2 },
  groups: [
    {
      key: "1. Promotions",
      count: 2,
      statuses: { ...STATUSES, failing: 1, verified: 1 },
      criteria: 2,
      passed: 1,
      epics: [{ number: 5, count: 2, status: "failing" }],
      personas: [
        { number: 1, count: 1, status: "failing" },
        { number: 2, count: 1, status: "verified" },
      ],
    },
    {
      key: "2. Service",
      count: 1,
      statuses: { ...STATUSES, verified: 1 },
      criteria: 0,
      passed: 0,
      epics: [{ number: 0, count: 1, status: "verified" }],
      personas: [{ number: 0, count: 1, status: "verified" }],
    },
  ],
  epics: [{ number: 5, title: "Promotions" }],
  personas: [
    { number: 1, name: "Léa" },
    { number: 2, name: "Karim" },
  ],
  sourceChanged: [],
};

const ROWS = [
  {
    ...REQUIREMENTS[0],
    group: "1. Promotions",
    useCases: [{ number: 7, state: "failing" }],
    criteria: 1,
    passed: 0,
  },
  {
    ...REQUIREMENTS[1],
    group: "1. Promotions",
    // Eight use cases: six are named.
    useCases: Array.from({ length: 8 }, (_, i) => ({
      number: i + 8,
      state: "stale",
    })),
    criteria: 8,
    passed: 8,
  },
  {
    ...REQUIREMENTS[2],
    group: "2. Service",
    useCases: [],
    criteria: 0,
    passed: 0,
  },
] as unknown as RequirementRow[];

/**
 * The groups each rows request named, and what the gaps answer.
 */
let asked: unknown[] = [];
const COVERAGE: RequirementCoverage = {
  must: { verified: 1, total: 2 },
  should: { verified: 1, total: 1 },
  failingMust: [{ number: 5, statement: "The discount is visible" }],
  blocking: false,
  gaps: {
    requirementsNotVerified: [
      { number: 5, statement: "The discount is visible", status: "failing" },
    ],
    useCasesWithoutRequirement: [{ number: 12, title: "Export" }],
    personasWithoutPassingUseCase: [{ number: 3, name: "Inès" }],
    epicsWithoutUseCase: [{ id: 6, number: 6, title: "Postgres move" }],
  },
};

let coverage: RequirementCoverage = COVERAGE;

let coverageReads = 0;

const marked: unknown[] = [];

class FakeLinkProvider extends LinkProvider {
  // matches the real client's own loose virtual-action shape
  override client(): any {
    return virtualClientFake({
      getRequirementRows: async (args: {
        body: { groups: Array<{ key: string; persona?: number }> };
      }) => {
        asked.push(args.body.groups);
        return args.body.groups.map((it) => {
          const rows = ROWS.filter(
            (row) =>
              row.group === it.key &&
              (it.persona === undefined || row.number === 5),
          );
          return { key: it.key, total: rows.length, rows };
        });
      },
      getRequirementGapCounts: async () => ({
        requirementsNotVerified: coverage.gaps.requirementsNotVerified.length,
        useCasesWithoutRequirement:
          coverage.gaps.useCasesWithoutRequirement.length,
        personasWithoutPassingUseCase:
          coverage.gaps.personasWithoutPassingUseCase.length,
        personasWithUnknownRole: 0,
        epicsWithoutUseCase: coverage.gaps.epicsWithoutUseCase.length,
      }),
      getRequirementCoverage: async () => {
        coverageReads += 1;
        return coverage;
      },
      setEpicTechnical: async (args: unknown) => {
        marked.push(args);
        return { ok: true };
      },
    });
  }
}

/**
 * The traceability matrix, a release's readiness and the coverage gaps
 * (#E153, #Q3774).
 */
describe("Traceability", () => {
  let alepha: Alepha | undefined;

  beforeAll(() => {
    setupJsdomMocks();
  });

  beforeEach(() => {
    asked = [];
    coverage = COVERAGE;
    coverageReads = 0;
  });

  // A gap section is folded until its header is clicked.
  const openGap = async (key: string) =>
    fireEvent.click(
      await within(await screen.findByTestId(`gap-${key}`)).findByRole(
        "button",
        { expanded: false },
      ),
    );

  afterEach(async () => {
    await alepha?.stop();
    alepha = undefined;
  });

  const boot = async (
    capabilities: string[] = ["plan"],
    fill?: (app: Alepha) => void,
  ) => {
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
      .with(PinnedPromptsSlot);
    if (fill) fill(alepha);
    await alepha.start();
    await alepha.inject(I18nProvider).setLang("en");
    alepha.store.set(currentProjectAtom, {
      ...projectFixture({ capabilities: capabilities as never }),
      slug: "acme",
      permissions: ["requirement:read", "requirement:write"],
    } as never);
    return alepha;
  };

  it("counts each chapter's requirements per epic and per persona, and opens a chapter on them (#E264)", async ({
    expect,
  }) => {
    const app = await boot();
    const selected: number[] = [];
    render(
      <AlephaContext.Provider value={app}>
        <TraceabilityMatrix
          projectId={1}
          overview={OVERVIEW}
          filter={{ groupBy: "chapter" }}
          onSelect={(number) => selected.push(number)}
        />
      </AlephaContext.Provider>,
    );

    const chapters = await screen.findAllByTestId("matrix-chapter");
    // An empty cell draws nothing.
    const cells = (row: HTMLElement) =>
      [...row.querySelectorAll("td:not(:first-child)")].map((it) => {
        const cell = it.querySelector("[data-cell]");
        return cell
          ? `${cell.textContent} ${cell.getAttribute("data-cell")}`
          : "";
      });
    expect(chapters.map(cells)).toEqual([
      ["2 failing", ""],
      ["", "1 verified"],
    ]);
    // Folded: no requirement was read.
    expect(screen.queryAllByTestId("matrix-row")).toHaveLength(0);
    expect(asked).toEqual([]);

    fireEvent.click(
      screen.getByRole("button", { name: "2. Service, None: 1" }),
    );
    expect((await screen.findByTestId("matrix-metric")).textContent).toBe(
      "99.97%",
    );
    expect(asked).toEqual([[{ key: "2. Service", size: 50, epic: 0 }]]);

    fireEvent.click(screen.getByRole("radio", { name: "Chapter × Persona" }));
    await waitFor(() =>
      expect(screen.getAllByTestId("matrix-chapter").map(cells)).toEqual([
        ["1 failing", "1 verified", ""],
        ["", "", "1 verified"],
      ]),
    );
    const lea = screen.getByRole("button", { name: "1. Promotions, #A1: 1" });
    fireEvent.click(lea);
    await screen.findByText("The discount is visible");
    // Only what the cell counts, and only its chapter.
    expect(screen.getAllByTestId("matrix-row")).toHaveLength(1);
    expect(lea.getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(screen.getByTestId("matrix-row"));
    expect(selected).toEqual([5]);

    // The same cell again closes it; the chapter's name opens all of it.
    fireEvent.click(lea);
    expect(screen.queryAllByTestId("matrix-row")).toHaveLength(0);
    fireEvent.click(
      screen.getByRole("button", { name: /^1\. Promotions ?2$/ }),
    );
    await screen.findByText("The discounted amount is sent");
    const [, long] = screen.getAllByTestId("matrix-row");
    expect(long.querySelectorAll("[data-use-case=stale]")).toHaveLength(6);
    expect(long.textContent).toContain("+2");
  });

  it("says a release's readiness, warning or blocking", async ({ expect }) => {
    const app = await boot();
    render(
      <AlephaContext.Provider value={app}>
        <ReadinessBanner
          release="2.4.0"
          readiness={readinessOf(REQUIREMENTS)}
          blocks={false}
        />
      </AlephaContext.Provider>,
    );
    const banner = await screen.findByTestId("readiness-banner");
    expect(banner.textContent).toContain("Release 2.4.0 readiness");
    expect(banner.textContent).toContain("Must 1 / 2 verified");
    expect(banner.textContent).toContain("Failing Must: #S5");
    expect(banner.textContent).toContain("Warning only");
  });

  it("lists the gaps and marks an epic technical", async ({ expect }) => {
    const app = await boot();
    render(
      <AlephaContext.Provider value={app}>
        <DialogProvider>
          <CoverageGaps projectId={1} canWrite />
        </DialogProvider>
      </AlephaContext.Provider>,
    );
    // Counted before any list is read, and a zero opens on nothing.
    await waitFor(() =>
      expect(screen.getByTestId("gap-personas").textContent).toBe(
        "Personas without a passing use case1",
      ),
    );
    expect(
      within(screen.getByTestId("gap-roles")).queryByRole("button"),
    ).toBeNull();
    expect(coverageReads).toBe(0);
    await openGap("personas");
    await screen.findByText(/Inès/);
    await openGap("usecases");
    expect(screen.getByTestId("gap-usecases").textContent).toContain("#U12");
    await openGap("epics");
    expect(coverageReads).toBe(1);
    fireEvent.click(
      screen.getByRole("button", { name: /Mark #E6 as technical/ }),
    );
    await waitFor(() => expect(marked).toHaveLength(1));
  });

  it("previews a long gap list and shows all of it on the toggle (#Q4833)", async ({
    expect,
  }) => {
    const app = await boot();
    coverage = {
      ...COVERAGE,
      gaps: {
        ...COVERAGE.gaps,
        requirementsNotVerified: Array.from({ length: 81 }, (_, i) => ({
          number: i + 1,
          statement: `Requirement ${i + 1}`,
          status: "not_covered" as const,
        })),
      },
    };
    render(
      <AlephaContext.Provider value={app}>
        <DialogProvider>
          <CoverageGaps projectId={1} canWrite />
        </DialogProvider>
      </AlephaContext.Provider>,
    );
    await openGap("requirements");
    const section = await screen.findByTestId("gap-requirements");
    const items = () => section.querySelectorAll("li");
    // The count is whole, the list a preview.
    await waitFor(() => expect(items()).toHaveLength(30));
    expect(section.firstElementChild?.textContent).toBe(
      "Requirements not verified81",
    );
    expect(section.textContent).not.toContain("#S31");
    const toggle = screen.getByTestId("gap-requirements-toggle");
    expect(toggle.textContent).toBe("Show all (81)");
    expect(toggle.getAttribute("aria-expanded")).toBe("false");

    fireEvent.click(toggle);
    await waitFor(() => expect(items()).toHaveLength(81));
    expect(section.textContent).toContain("#S81");
    expect(toggle.textContent).toBe("Show less");

    fireEvent.click(toggle);
    await waitFor(() => expect(items()).toHaveLength(30));
    // A short section has no toggle.
    expect(screen.queryByTestId("gap-usecases-toggle")).toBeNull();
  });

  it("offers each requirement and epic gap the prompts pinned on its view, and none without Prompts (#Q4752)", async ({
    expect,
  }) => {
    const pinned: Array<[string, unknown]> = [];
    const fill = (app: Alepha) =>
      app.inject(PinnedPromptsSlot).fill({
        Button: () => null,
        usePins: () => ({
          rowGroup: (page, item) => {
            pinned.push([page, item]);
            return [
              {
                label: "Prompts",
                children: [
                  {
                    label:
                      page === "epic"
                        ? "Draft an epic's use cases"
                        : "Draft use cases",
                    children: [{ label: "Copy prompt", onClick: () => {} }],
                  },
                ],
              },
            ];
          },
          runs: () => [],
          dialog: null,
        }),
      });

    const app = await boot(["plan", "prompts"], fill);
    const { unmount } = render(
      <AlephaContext.Provider value={app}>
        <DialogProvider>
          <CoverageGaps projectId={1} canWrite />
        </DialogProvider>
      </AlephaContext.Provider>,
    );
    await openGap("requirements");
    await openGap("epics");
    expect(
      await screen.findByRole("button", { name: "Prompts for #S5" }),
    ).toBeDefined();
    expect(
      screen.getByRole("button", { name: "Prompts for #E6" }),
    ).toBeDefined();
    // No Verify's one-button draft any more.
    expect(screen.queryByText("Agent: draft use cases")).toBeNull();
    expect(pinned).toContainEqual([
      "requirement",
      { type: "requirement", value: "5" },
    ]);
    expect(pinned).toContainEqual(["epic", { type: "epic", value: "6" }]);
    // A use case or persona gap has no view prompts are pinned to here.
    await openGap("usecases");
    expect(
      screen.queryByRole("button", { name: /Prompts for #U12/ }),
    ).toBeNull();
    unmount();
    await alepha?.stop();

    const off = await boot(["plan"], fill);
    render(
      <AlephaContext.Provider value={off}>
        <DialogProvider>
          <CoverageGaps projectId={1} canWrite />
        </DialogProvider>
      </AlephaContext.Provider>,
    );
    await openGap("requirements");
    await screen.findByText("#S5");
    expect(screen.queryByRole("button", { name: /Prompts for/ })).toBeNull();
  });
});
