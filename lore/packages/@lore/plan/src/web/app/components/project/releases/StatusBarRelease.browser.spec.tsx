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
import { AlephaContext, AlephaReact } from "alepha/react";
import { AlephaReactI18n, I18nProvider } from "alepha/react/i18n";
import { $page, AlephaReactRouter } from "alepha/react/router";
import { setupJsdomMocks } from "alepha/testing/react";
import { afterEach, beforeAll, describe, it } from "vitest";

import type { ReleaseResource } from "../../../../../api/schemas/releaseResourceSchema.ts";
import { currentReleasesAtom } from "../../../atoms/currentReleasesAtom.ts";
import { PlanI18n } from "../../../services/PlanI18n.ts";
import StatusBarRelease from "./StatusBarRelease.tsx";

class Routes {
  project = $page({
    name: "project",
    path: "/:projectSlug",
    component: () => null,
  });
}

const makeRelease = (overrides: Partial<ReleaseResource>): ReleaseResource => ({
  id: 1,
  projectId: 7,
  number: 1,
  tag: "1.0.0",
  title: "1.0.0",
  description: "",
  createdAt: "2026-12-01T00:00:00.000Z",
  updatedAt: "2026-12-17T00:00:00.000Z",
  progress: { completed: 8, inProgress: 1, shelved: 0, total: 10 },
  ...overrides,
});

describe("StatusBarRelease", () => {
  beforeAll(() => {
    setupJsdomMocks();
  });

  let alepha: Alepha | undefined;

  afterEach(async () => {
    cleanup();
    await alepha?.stop();
    alepha = undefined;
  });

  const mount = async (releases: ReleaseResource[], enabled = true) => {
    alepha = Alepha.create()
      .with(AlephaLogger)
      .with(AlephaDateTime)
      .with(AlephaReact)
      .with(AlephaReactI18n)
      .with(AlephaReactRouter);
    alepha.inject(Routes);
    alepha.inject(I18n);
    alepha.inject(PlanI18n);
    await alepha.start();
    await alepha.inject(I18nProvider).setLang("en");
    alepha.store.set(
      currentProjectAtom,
      projectFixture({
        id: 7,
        slug: "acme",
        capabilities: ["plan"],
        options: { plan: { releases: enabled } },
      }),
    );
    alepha.store.set(currentReleasesAtom, releases);

    return render(
      <AlephaContext.Provider value={alepha}>
        <StatusBarRelease />
      </AlephaContext.Provider>,
    );
  };

  it("prefers the default open release and opens a breakdown popover", async ({
    expect,
  }) => {
    await mount([
      makeRelease({
        id: 1,
        number: 1,
        tag: "1.0.0",
        releasedAt: "2026-12-01T00:00:00.000Z",
      }),
      makeRelease({
        id: 2,
        number: 2,
        tag: "1.1.0",
        progress: { completed: 2, inProgress: 1, shelved: 0, total: 10 },
      }),
      makeRelease({
        id: 3,
        number: 3,
        tag: "1.2.0",
        defaultSince: "2026-12-10T00:00:00.000Z",
        progress: { completed: 9, inProgress: 1, shelved: 1, total: 10 },
      }),
    ]);

    const trigger = screen.getByTestId("status-bar-release");
    expect(trigger.textContent).toContain("1.2.0");
    expect(trigger.textContent).toContain("90%");

    fireEvent.click(trigger);
    await waitFor(() => {
      expect(screen.getByTestId("status-bar-release-popover")).toBeTruthy();
    });
    const popoverText =
      screen.getByTestId("status-bar-release-popover").textContent ?? "";
    expect(popoverText).toContain("Default");
    expect(popoverText).toContain("1.1.0");
    expect(popoverText).toContain("1 shelved");
  });

  it("never shows a draft release, alone or among the others (#Q6382)", async ({
    expect,
  }) => {
    const draft = makeRelease({
      id: 1,
      tag: "2.0.0",
      draftAt: "2026-12-10T00:00:00.000Z",
    });
    await mount([draft]);
    expect(screen.queryByTestId("status-bar-release")).toBeNull();

    cleanup();
    await alepha?.stop();
    await mount([draft, makeRelease({ id: 2, tag: "3.0.0" })]);
    const button = screen.getByTestId("status-bar-release");
    expect(button.textContent).toContain("3.0.0");
    fireEvent.click(button);
    const popover = await screen.findByTestId("status-bar-release-popover");
    expect(popover.textContent).not.toContain("2.0.0");
  });

  it("returns null when plan.releases is disabled", async ({ expect }) => {
    await mount([makeRelease({ id: 1, tag: "1.0.0" })], false);
    expect(screen.queryByTestId("status-bar-release")).toBeNull();
  });
});
