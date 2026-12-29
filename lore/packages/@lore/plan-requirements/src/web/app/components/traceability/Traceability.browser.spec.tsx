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
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Alepha } from "alepha";
import { AlephaDateTime } from "alepha/datetime";
import { AlephaLogger } from "alepha/logger";
import { AlephaContext, AlephaReact } from "alepha/react";
import { AlephaReactI18n, I18nProvider } from "alepha/react/i18n";
import { AlephaReactRouter } from "alepha/react/router";
import { LinkProvider } from "alepha/server/links";
import { setupJsdomMocks } from "alepha/testing/react";
import { afterEach, beforeAll, describe, it } from "vitest";

import { readinessOf } from "../../../../api/requirementReadiness.ts";
import type { RequirementCoverage } from "../../../../api/schemas/requirementCoverageSchema.ts";
import type { RequirementResource } from "../../../../api/schemas/requirementResourceSchema.ts";
import type { UseCaseResource } from "../../../../api/schemas/useCaseResourceSchema.ts";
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

const USE_CASES = [
  {
    id: 7,
    number: 7,
    title: "Apply a code",
    state: "failed",
    stale: false,
    actors: [{ personaId: 1, number: 1, name: "Léa", role: "primary" }],
  },
  {
    id: 8,
    number: 8,
    title: "Pay",
    state: "passed",
    stale: true,
    actors: [{ personaId: 2, number: 2, name: "Karim", role: "primary" }],
  },
] as unknown as UseCaseResource[];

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

const marked: unknown[] = [];

class FakeLinkProvider extends LinkProvider {
  // matches the real client's own loose virtual-action shape
  override client(): any {
    return virtualClientFake({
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

  it("draws the matrix three ways, with the Metric column", async ({
    expect,
  }) => {
    const app = await boot();
    const selected: number[] = [];
    render(
      <AlephaContext.Provider value={app}>
        <TraceabilityMatrix
          requirements={REQUIREMENTS}
          useCases={USE_CASES}
          personas={
            [
              { id: 1, number: 1, name: "Léa" },
              { id: 2, number: 2, name: "Karim" },
            ] as never
          }
          onSelect={(number) => selected.push(number)}
        />
      </AlephaContext.Provider>,
    );

    const rows = await screen.findAllByTestId("matrix-row");
    expect(rows).toHaveLength(3);
    // An empty cell draws nothing, and a run of them is one cell (#Q6529).
    const cells = (row: HTMLElement) =>
      [...row.querySelectorAll<HTMLTableCellElement>("td:not(:first-child)")]
        .filter((it) => !it.querySelector("[data-testid=matrix-metric]"))
        .map(
          (it) =>
            it.querySelector("[data-cell]")?.getAttribute("data-cell") ??
            `empty ${it.colSpan}`,
        );
    expect(cells(rows[0])).toEqual(["failing", "empty 1", "empty 1"]);
    expect(cells(rows[1])).toEqual(["empty 1", "stale", "empty 1"]);
    expect(cells(rows[2])).toEqual(["empty 2"]);
    expect(screen.getByTestId("matrix-metric").textContent).toBe("99.97%");
    fireEvent.click(rows[0]);
    expect(selected).toEqual([5]);

    fireEvent.click(screen.getByRole("radio", { name: "Req × Epic" }));
    await waitFor(() =>
      expect(cells(screen.getAllByTestId("matrix-row")[0])).toEqual([
        "failing",
        "empty 1",
      ]),
    );

    fireEvent.click(screen.getByRole("radio", { name: "Persona × UC" }));
    await waitFor(() =>
      expect(cells(screen.getAllByTestId("matrix-row")[1])).toEqual([
        "empty 1",
        "stale",
      ]),
    );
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
          <CoverageGaps projectId={1} canWrite coverage={COVERAGE} />
        </DialogProvider>
      </AlephaContext.Provider>,
    );
    expect((await screen.findByTestId("gap-personas")).textContent).toContain(
      "#A3 Inès",
    );
    expect(screen.getByTestId("gap-usecases").textContent).toContain("#U12");
    fireEvent.click(
      screen.getByRole("button", { name: /Mark #E6 as technical/ }),
    );
    await waitFor(() => expect(marked).toHaveLength(1));
  });

  it("previews a long gap list and shows all of it on the toggle (#Q4833)", async ({
    expect,
  }) => {
    const app = await boot();
    const long: RequirementCoverage = {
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
          <CoverageGaps projectId={1} canWrite coverage={long} />
        </DialogProvider>
      </AlephaContext.Provider>,
    );
    const section = await screen.findByTestId("gap-requirements");
    const items = () => section.querySelectorAll("li");
    // The count is whole, the list a preview.
    expect(section.firstElementChild?.textContent).toBe(
      "Requirements not verified81",
    );
    expect(items()).toHaveLength(10);
    expect(section.textContent).not.toContain("#S11");
    const toggle = screen.getByTestId("gap-requirements-toggle");
    expect(toggle.textContent).toBe("Show all (81)");
    expect(toggle.getAttribute("aria-expanded")).toBe("false");

    fireEvent.click(toggle);
    await waitFor(() => expect(items()).toHaveLength(81));
    expect(section.textContent).toContain("#S81");
    expect(toggle.textContent).toBe("Show less");

    fireEvent.click(toggle);
    await waitFor(() => expect(items()).toHaveLength(10));
    // A short section has no toggle.
    expect(screen.queryByTestId("gap-usecases-toggle")).toBeNull();
  });

  it("offers each requirement and epic gap the prompts pinned on its view, and none without Prompts (#Q4752)", async ({
    expect,
  }) => {
    const asked: Array<[string, unknown]> = [];
    const fill = (app: Alepha) =>
      app.inject(PinnedPromptsSlot).fill({
        Button: () => null,
        usePins: () => ({
          rowGroup: (page, item) => {
            asked.push([page, item]);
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
          dialog: null,
        }),
      });

    const app = await boot(["plan", "prompts"], fill);
    const { unmount } = render(
      <AlephaContext.Provider value={app}>
        <DialogProvider>
          <CoverageGaps projectId={1} canWrite coverage={COVERAGE} />
        </DialogProvider>
      </AlephaContext.Provider>,
    );
    await screen.findByTestId("gap-requirements");
    expect(
      screen.getByRole("button", { name: "Prompts for #S5" }),
    ).toBeDefined();
    expect(
      screen.getByRole("button", { name: "Prompts for #E6" }),
    ).toBeDefined();
    // No Verify's one-button draft any more.
    expect(screen.queryByText("Agent: draft use cases")).toBeNull();
    expect(asked).toContainEqual([
      "requirement",
      { type: "requirement", value: "5" },
    ]);
    expect(asked).toContainEqual(["epic", { type: "epic", value: "6" }]);
    // A use case or persona gap has no view prompts are pinned to here.
    expect(
      screen.queryByRole("button", { name: /Prompts for #U12/ }),
    ).toBeNull();
    unmount();
    await alepha?.stop();

    const off = await boot(["plan"], fill);
    render(
      <AlephaContext.Provider value={off}>
        <DialogProvider>
          <CoverageGaps projectId={1} canWrite coverage={COVERAGE} />
        </DialogProvider>
      </AlephaContext.Provider>,
    );
    await screen.findByTestId("gap-requirements");
    expect(screen.queryByRole("button", { name: /Prompts for/ })).toBeNull();
  });
});
