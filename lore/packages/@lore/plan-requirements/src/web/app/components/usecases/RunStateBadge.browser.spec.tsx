import { DialogProvider, TooltipProvider } from "@alepha/ui";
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
import {
  $page,
  AlephaReactRouter,
  ReactBrowserProvider,
} from "alepha/react/router";
import { LinkProvider } from "alepha/server/links";
import { setupJsdomMocks } from "alepha/testing/react";
import type { ReactNode } from "react";
import { afterEach, beforeAll, describe, it } from "vitest";

import type { UseCaseResource } from "../../../../api/schemas/useCaseResourceSchema.ts";
import { PlanRequirementsI18n } from "../../services/PlanRequirementsI18n.ts";
import UseCasesPage from "../pages/UseCasesPage.tsx";
import PersonaUseCases from "../personas/PersonaUseCases.tsx";
import RunStateBadge from "./RunStateBadge.tsx";
import UseCaseAside from "./UseCaseAside.tsx";

const STALE = {
  id: 1,
  projectId: 1,
  number: 1,
  title: "Order as a guest",
  status: "ready",
  priority: "high",
  preconditions: "",
  scenarioVersion: 2,
  state: "passed",
  stale: true,
  criterionSeq: 0,
  actors: [{ personaId: 10, number: 2, name: "Léa", role: "primary" }],
  steps: [],
  alternatives: [],
  criteria: [],
  coveredBy: [],
  createdAt: "2026-11-10T10:00:00.000Z",
  updatedAt: "2026-11-10T10:00:00.000Z",
} as unknown as UseCaseResource;

class FakeLinkProvider extends LinkProvider {
  // matches the real client's own loose virtual-action shape
  override client(): any {
    return virtualClientFake({
      getUseCases: async () => [STALE],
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
 * The Stale badge says why the result is stale and what clears it, in the
 * three places that draw it (#Q6525).
 */
describe("RunStateBadge - the Stale tooltip", () => {
  let alepha: Alepha | undefined;

  beforeAll(() => {
    setupJsdomMocks();
  });

  afterEach(async () => {
    await alepha?.stop();
    alepha = undefined;
  });

  const mount = async (node: ReactNode, lang: "en" | "fr" = "en") => {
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
    await alepha.inject(I18nProvider).setLang(lang);
    alepha.store.set(currentProjectAtom, {
      ...projectFixture({ capabilities: ["plan"] }),
      slug: "acme",
      permissions: ["usecase:read"],
    } as never);
    render(
      <AlephaContext.Provider value={alepha}>
        <TooltipProvider delay={0}>
          <DialogProvider>{node}</DialogProvider>
        </TooltipProvider>
      </AlephaContext.Provider>,
    );
    return alepha;
  };

  const tooltip = () =>
    document.querySelector('[data-slot="tooltip-content"]')?.textContent;

  /**
   * The badge, not the list's "Stale" counter above it.
   */
  const findStaleBadge = () =>
    screen.findByText("Stale", { selector: '[data-variant="tint"]' });

  const hover = (element: HTMLElement) => {
    fireEvent.pointerEnter(element, { pointerType: "mouse" });
    fireEvent.mouseEnter(element);
    fireEvent.pointerMove(element, { pointerType: "mouse" });
    fireEvent.mouseMove(element);
  };

  const HINT =
    "A covering quest was completed after the last run, or the scenario changed since. Run the use case again to clear it.";

  it.for([
    ["the use cases list", () => <UseCasesPage />],
    [
      "a persona's use cases",
      () => <PersonaUseCases personaId={10} useCases={[STALE]} />,
    ],
    ["the use case's side panel", () => <UseCaseAside useCase={STALE} />],
  ] as const)("explains Stale in %s", async ([, node], { expect }) => {
    await mount(node());
    const badge = await findStaleBadge();
    expect(tooltip()).toBeUndefined();
    hover(badge);
    await waitFor(() => expect(tooltip()).toBe(HINT));
  });

  it("speaks French", async ({ expect }) => {
    await mount(<RunStateBadge state="passed" stale />, "fr");
    hover(await screen.findByText("Périmé"));
    await waitFor(() =>
      expect(tooltip()).toMatch(/Rejouez le cas d’usage pour lever ce statut/),
    );
  });

  it("leaves a click on the badge to its row, which opens the use case", async ({
    expect,
  }) => {
    const app = await mount(<UseCasesPage />);
    const badge = await findStaleBadge();
    hover(badge);
    await waitFor(() => expect(tooltip()).toBe(HINT));
    fireEvent.click(badge);
    await waitFor(() =>
      expect(app.inject(ReactBrowserProvider).url).toBe(
        "/acme/requirements/use-cases/1",
      ),
    );
  });

  it("shows no tooltip on a result that is not stale", async ({ expect }) => {
    await mount(<RunStateBadge state="passed" />);
    hover(await screen.findByText("Passed"));
    expect(screen.queryByText("Stale")).toBeNull();
    expect(tooltip()).toBeUndefined();
  });
});
