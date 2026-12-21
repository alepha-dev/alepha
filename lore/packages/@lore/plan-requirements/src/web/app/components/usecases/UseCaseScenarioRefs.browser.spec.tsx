import { DialogProvider } from "@alepha/ui";
import { projectFixture, virtualClientFake } from "@lore/core/testing";
import {
  BrowserDownload,
  currentProjectAtom,
  ElementReferenceRegistry,
  I18n,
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
import { $page, AlephaReactRouter } from "alepha/react/router";
import { LinkProvider } from "alepha/server/links";
import { setupJsdomMocks } from "alepha/testing/react";
import { afterEach, beforeAll, describe, it } from "vitest";

import type { UseCaseResource } from "../../../../api/schemas/useCaseResourceSchema.ts";
import { PlanRequirementsI18n } from "../../services/PlanRequirementsI18n.ts";
import { personaHueOf } from "../personas/personaHue.ts";
import { parseScenarioStepTokens } from "./scenarioRefs.ts";
import UseCasePage from "./UseCasePage.tsx";

const makeUseCase = (over: Partial<UseCaseResource>): UseCaseResource =>
  ({
    id: 1,
    projectId: 1,
    number: 1,
    title: "Use case",
    status: "ready",
    priority: "medium",
    preconditions: "",
    scenarioVersion: 1,
    state: "never_run",
    stale: false,
    criterionSeq: 1,
    actors: [
      { personaId: 1, number: 1, name: "Julie", role: "primary" },
      { personaId: 2, number: 2, name: "Sophie", role: "primary" },
    ],
    steps: [],
    alternatives: [],
    criteria: [
      {
        id: 1,
        key: "C1",
        position: 1,
        text: "Check a device from a phone",
        method: "manual",
      },
    ],
    coveredBy: [],
    createdAt: "2026-12-16T10:00:00.000Z",
    updatedAt: "2026-12-16T10:00:00.000Z",
    ...over,
  }) as UseCaseResource;

const BY_NUMBER: Record<number, UseCaseResource> = {
  1: makeUseCase({
    id: 1,
    number: 1,
    title: "Identify a device by scanning its label",
    status: "ready",
    steps: [
      {
        id: 11,
        position: 1,
        actorPersonaId: 1,
        text: "Camera opened from the search field",
      },
      {
        id: 12,
        position: 2,
        text: "Label read: the device is found by its code",
      },
      {
        id: 13,
        position: 3,
        text: "Device sheet opened, as in [[#U3]]",
      },
    ],
  }),
  2: makeUseCase({
    id: 2,
    number: 2,
    title: "Keep working on a phone without network",
    status: "draft",
    steps: [
      { id: 21, position: 1, text: "Offline banner shown when network drops" },
    ],
  }),
  3: makeUseCase({
    id: 3,
    number: 3,
    title: "Read a device sheet",
    status: "draft",
    steps: [
      { id: 31, position: 1, text: "Modules shown with their state" },
      {
        id: 32,
        position: 2,
        actorPersonaId: 1,
        text: "Back to another device, scanned as in [[#U1]]",
      },
      {
        id: 33,
        position: 3,
        actorPersonaId: 2,
        text: "Deep step referencing [[#U6]]",
      },
    ],
  }),
  4: makeUseCase({
    id: 4,
    number: 4,
    title: "Create and assign interventions",
    status: "ready",
    steps: [
      {
        id: 41,
        position: 1,
        actorPersonaId: 2,
        text: "Intervention assigned to a maintainer",
      },
    ],
  }),
  5: makeUseCase({
    id: 5,
    number: 5,
    title: "Use app on a tablet or smartphone",
    status: "ready",
    preconditions: "**Trigger:** An agent stands in front of a faulty gate.",
    steps: [
      {
        id: 51,
        position: 1,
        actorPersonaId: 1,
        text: "Page opened with the usual account",
      },
      {
        id: 52,
        position: 2,
        text: "Screen fits the device",
      },
      {
        id: 53,
        position: 3,
        actorPersonaId: 1,
        text: "Device found: by code, search or scan ([[#U1]]), with its modules",
      },
      {
        id: 54,
        position: 4,
        actorPersonaId: 1,
        text: "Decision recorded with intervention ([[#U4]]) or offline as in [[#U2]]",
      },
    ],
    alternatives: [
      {
        id: 1,
        key: "1a",
        text: "Supervisor follows from a tablet, see [[#U2]]",
      },
    ],
  }),
  6: makeUseCase({
    id: 6,
    number: 6,
    title: "Level three use case",
    status: "validated",
    steps: [
      {
        id: 61,
        position: 1,
        text: "Depth 3 step pointing to [[#U7]]",
      },
    ],
  }),
  7: makeUseCase({
    id: 7,
    number: 7,
    title: "Level four use case",
    status: "ready",
    steps: [
      {
        id: 71,
        position: 1,
        text: "Depth 4 step should not auto-expand",
      },
    ],
  }),
  8: makeUseCase({
    id: 8,
    number: 8,
    title: "First sibling flow",
    status: "ready",
    steps: [{ id: 81, position: 1, text: "First sibling cites [[#U3]]" }],
  }),
  9: makeUseCase({
    id: 9,
    number: 9,
    title: "Second sibling flow",
    status: "ready",
    steps: [{ id: 91, position: 1, text: "Second sibling cites [[#U3]]" }],
  }),
};

class FakeLinkProvider extends LinkProvider {
  override client(): any {
    return virtualClientFake({
      getUseCaseByNumber: async ({
        params,
      }: {
        params: { number: number };
      }) => {
        const found = BY_NUMBER[params.number];
        if (!found) throw new Error(`Unknown use case ${params.number}`);
        return found;
      },
      getUseCaseRefs: async () =>
        Object.values(BY_NUMBER).map((u) => ({
          number: u.number,
          title: u.title,
        })),
      getUseCases: async () => Object.values(BY_NUMBER),
      getPersonas: async () => [],
      getUseCaseCoverage: async () => [],
    });
  }
}

class StubPages {
  projectUseCase = $page({
    name: "projectUseCase",
    path: "/:projectSlug/requirements/use-cases/:useCaseNumber",
    component: () => null,
  });
  projectUseCases = $page({
    name: "projectUseCases",
    path: "/:projectSlug/requirements/use-cases",
    component: () => null,
  });
}

/**
 * Use case scenario inline references, Open all / Close all, loop guard,
 * preconditions callout, and actor colours (#Q5270).
 */
describe("Use case scenario references (#Q5270)", () => {
  let alepha: Alepha | undefined;

  beforeAll(() => {
    setupJsdomMocks();
  });

  afterEach(async () => {
    await alepha?.stop();
    alepha = undefined;
  });

  const boot = async () => {
    alepha = Alepha.create()
      .with(AlephaLogger)
      .with(AlephaDateTime)
      .with({ provide: LinkProvider, use: FakeLinkProvider })
      .with(AlephaReact)
      .with(BrowserDownload)
      .with(AlephaReactRouter)
      .with(AlephaReactI18n)
      .with(I18n)
      .with(PlanRequirementsI18n)
      .with(PlanI18n)
      .with(RememberI18n)
      .with(ShipI18n)
      .with(ElementReferenceRegistry)
      .with(PinnedPromptsSlot)
      .with(StubPages);
    await alepha.start();
    await alepha.inject(I18nProvider).setLang("en");
    alepha.store.set(currentProjectAtom, {
      ...projectFixture({ capabilities: ["plan"] }),
      slug: "acme",
      permissions: ["usecase:read", "usecase:write"],
    } as never);
    return alepha;
  };

  const mountPage = (app: Alepha, useCase: UseCaseResource = BY_NUMBER[5]) =>
    render(
      <AlephaContext.Provider value={app}>
        <DialogProvider>
          <UseCasePage useCase={useCase} />
        </DialogProvider>
      </AlephaContext.Provider>,
    );

  it("binds adjacent brackets and punctuation to inline reference tokens", ({
    expect,
  }) => {
    const tokens = parseScenarioStepTokens(
      "Device found: by code, search or scan ([[#U1]]), with its modules",
    );
    expect(tokens).toEqual([
      { kind: "text", text: "Device found: by code, search or scan " },
      { kind: "ref", number: 1, leading: "(", trailing: ")," },
      { kind: "text", text: " with its modules" },
    ]);
  });

  it("unfolds one cited use case in place on click, folds on second click, and leaves Ctrl/Cmd-click as a link", async ({
    expect,
  }) => {
    const app = await boot();
    mountPage(app);

    // Preconditions stand out in their callout, and actor avatars appear in the aside.
    expect(screen.getByTestId("scenario-preconditions")).toBeTruthy();
    expect(screen.getByTestId("scenario-refs-count").textContent).toBe(
      "Cited use cases: 0 of 3 open",
    );

    // Wait for chip titles to load.
    const u1Chip = await waitFor(() => {
      const chip = screen
        .getAllByTestId("scenario-ref")
        .find((el) => el.getAttribute("data-ref-number") === "1");
      if (!chip?.textContent?.includes("Identify a device")) {
        throw new Error("U1 chip title not loaded yet");
      }
      return chip;
    });

    // Ctrl/Cmd-click does not toggle the expansion.
    fireEvent.click(u1Chip, { ctrlKey: true });
    expect(screen.queryByTestId("scenario-ref-expansion")).toBeNull();
    fireEvent.click(u1Chip, { metaKey: true });
    expect(screen.queryByTestId("scenario-ref-expansion")).toBeNull();

    // Plain click unfolds #U1 in place with 3.1, 3.2, 3.3 sub-steps.
    fireEvent.click(u1Chip);
    const expansion = await screen.findByTestId("scenario-ref-expansion");
    expect(expansion.getAttribute("data-ref-number")).toBe("1");
    expect(expansion.textContent).toContain("3.1");
    expect(expansion.textContent).toContain(
      "Camera opened from the search field",
    );
    expect(expansion.textContent).toContain("Open the page");
    expect(screen.getByTestId("scenario-refs-count").textContent).toBe(
      "Cited use cases: 1 of 3 open",
    );
    expect(u1Chip.getAttribute("aria-expanded")).toBe("true");

    // Second click folds it back.
    fireEvent.click(u1Chip);
    await waitFor(() => {
      expect(screen.queryByTestId("scenario-ref-expansion")).toBeNull();
    });
    expect(screen.getByTestId("scenario-refs-count").textContent).toBe(
      "Cited use cases: 0 of 3 open",
    );
  });

  it("opens all cited use cases down to 3 levels, guards loops, allows per-chip override, and closes all", async ({
    expect,
  }) => {
    const app = await boot();
    mountPage(app);

    await screen.findByTestId("scenario-refs-bar");
    fireEvent.click(screen.getByRole("button", { name: /Open all/ }));

    // Counter shows all 3 top-level cited use cases open.
    expect(screen.getByTestId("scenario-refs-count").textContent).toBe(
      "Cited use cases: 3 of 3 open",
    );

    // Depth 1 (#U1, #U4, #U2), Depth 2 (#U3 under 3.3), and Depth 3 (#U6 under 3.3.3) all unfold;
    // Depth 4 (#U7 under 3.3.3.1) stays closed as a plain link.
    await waitFor(() => {
      const expandedNumbers = screen
        .getAllByTestId("scenario-ref-expansion")
        .map((el) => el.getAttribute("data-ref-number"));
      expect(expandedNumbers).toContain("1");
      expect(expandedNumbers).toContain("3");
      expect(expandedNumbers).toContain("6");
      expect(expandedNumbers).toContain("4");
      expect(expandedNumbers).toContain("2");
      expect(expandedNumbers).not.toContain("7");
    });

    // Loop guard: #U1 cited inside #U3 (U5 -> U1 -> U3 -> U1) is marked as a cycle and never unfolds.
    const cycleChip = screen
      .getAllByTestId("scenario-ref")
      .find(
        (el) =>
          el.getAttribute("data-ref-number") === "1" &&
          el.getAttribute("data-cycle") === "true",
      );
    expect(cycleChip).toBeTruthy();
    expect(cycleChip?.getAttribute("aria-expanded")).toBeNull();
    const expandedBefore = screen.getAllByTestId(
      "scenario-ref-expansion",
    ).length;
    fireEvent.click(cycleChip!);
    expect(screen.getAllByTestId("scenario-ref-expansion")).toHaveLength(
      expandedBefore,
    );

    // Clicking one top-level chip after Open all overrides that chip only.
    const u4Chip = screen
      .getAllByTestId("scenario-ref")
      .find((el) => el.getAttribute("data-ref-number") === "4");
    fireEvent.click(u4Chip!);
    expect(screen.getByTestId("scenario-refs-count").textContent).toBe(
      "Cited use cases: 2 of 3 open",
    );
    await waitFor(() => {
      const expandedNumbers = screen
        .getAllByTestId("scenario-ref-expansion")
        .map((el) => el.getAttribute("data-ref-number"));
      expect(expandedNumbers).not.toContain("4");
      expect(expandedNumbers).toContain("1");
      expect(expandedNumbers).toContain("2");
    });

    // Close all collapses everything.
    fireEvent.click(screen.getByRole("button", { name: /Close all/ }));
    expect(screen.getByTestId("scenario-refs-count").textContent).toBe(
      "Cited use cases: 0 of 3 open",
    );
    await waitFor(() => {
      expect(screen.queryByTestId("scenario-ref-expansion")).toBeNull();
    });
  });

  it("renders actor badges in persona hues, System neutral, and plain link chips in Lanes and alternatives", async ({
    expect,
  }) => {
    const app = await boot();
    mountPage(app);

    const julieHue = personaHueOf("Julie").split(" ")[0];
    const stepsList = screen.getByTestId("scenario-steps");
    const julieBadge = [...stepsList.querySelectorAll("span")].find(
      (el) => el.textContent === "Julie",
    );
    const systemBadge = [...stepsList.querySelectorAll("span")].find(
      (el) => el.textContent === "System",
    );
    expect(julieBadge?.className).toContain(julieHue);
    expect(systemBadge?.className).toContain("border-dashed");

    // Alternatives chip is a plain link (no aria-expanded).
    const altChip = screen
      .getAllByTestId("scenario-ref")
      .find(
        (el) =>
          el.getAttribute("data-ref-number") === "2" &&
          el.getAttribute("aria-expanded") === null,
      );
    expect(altChip).toBeTruthy();

    // Switch to Lanes: counter bar hides, lane headers use actor badges, chips are plain links.
    fireEvent.click(screen.getByRole("radio", { name: "Lanes" }));
    expect(screen.queryByTestId("scenario-refs-bar")).toBeNull();
    const lanes = screen.getByTestId("scenario-lanes");
    const laneJulie = [...lanes.querySelectorAll("span")].find(
      (el) => el.textContent === "Julie",
    );
    expect(laneJulie?.className).toContain(julieHue);
    const laneChips = [
      ...lanes.querySelectorAll('[data-testid="scenario-ref"]'),
    ];
    expect(laneChips.length).toBeGreaterThan(0);
    for (const chip of laneChips) {
      expect(chip.getAttribute("aria-expanded")).toBeNull();
    }
  });

  it("keeps nested expansions independent across sibling use cases cited from the same step", async ({
    expect,
  }) => {
    const app = await boot();
    const root = makeUseCase({
      id: 10,
      number: 10,
      title: "Root citing two siblings",
      steps: [
        {
          id: 101,
          position: 1,
          text: "Run [[#U8]] and [[#U9]] from the same step",
        },
      ],
    });
    mountPage(app, root);

    const chips = await waitFor(() => {
      const found = screen.getAllByTestId("scenario-ref");
      if (found.length < 2) throw new Error("sibling chips not rendered");
      return found;
    });
    fireEvent.click(chips[0]);
    fireEvent.click(chips[1]);

    const nestedU3Chips = await waitFor(() => {
      const found = screen
        .getAllByTestId("scenario-ref")
        .filter((el) => el.getAttribute("data-ref-number") === "3");
      if (found.length !== 2) throw new Error("nested U3 chips not loaded");
      return found;
    });

    // Expanding #U3 inside #U8 must not expand #U3 inside #U9.
    fireEvent.click(nestedU3Chips[0]);
    await waitFor(() => {
      const u3Expansions = screen
        .getAllByTestId("scenario-ref-expansion")
        .filter((el) => el.getAttribute("data-ref-number") === "3");
      expect(u3Expansions).toHaveLength(1);
    });
    expect(nestedU3Chips[0].getAttribute("aria-expanded")).toBe("true");
    expect(nestedU3Chips[1].getAttribute("aria-expanded")).toBe("false");
  });
});
