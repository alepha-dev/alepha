import { projectFixture } from "@lore/core/testing";
import { currentProjectAtom, I18n } from "@lore/core/web";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Alepha } from "alepha";
import { AlephaDateTime } from "alepha/datetime";
import { AlephaLogger } from "alepha/logger";
import { AlephaContext, AlephaReact } from "alepha/react";
import { AlephaReactI18n, I18nProvider } from "alepha/react/i18n";
import { AlephaReactRouter } from "alepha/react/router";
import { setupJsdomMocks } from "alepha/testing/react";
import { afterEach, beforeAll, describe, expect, it } from "vitest";

import { questLogCollapsedAtom } from "../../atoms/questLogCollapsedAtom.ts";
import { PlanI18n } from "../../services/PlanI18n.ts";
import ProjectQuestLogAside from "./ProjectQuestLogAside.tsx";

/**
 * The Quest Log pane beside the Quests pages (#Q4887): collapsed to its
 * rail until the reader opens it, and kept as they leave it.
 */
describe("ProjectQuestLogAside", () => {
  let alepha: Alepha | undefined;

  beforeAll(() => {
    setupJsdomMocks();
  });

  afterEach(async () => {
    cleanup();
    await alepha?.stop();
    alepha = undefined;
    // The atom persists as a cookie: each spec starts without one.
    document.cookie = "lor.quests.log-collapsed=; max-age=0; path=/";
  });

  const mount = async (
    persisted?: { collapsed: boolean },
    options?: Record<string, boolean>,
  ) => {
    if (persisted) {
      document.cookie = `lor.quests.log-collapsed=${encodeURIComponent(
        JSON.stringify(persisted),
      )}; path=/`;
    }
    alepha = Alepha.create()
      .with(AlephaLogger)
      .with(AlephaDateTime)
      .with(AlephaReact)
      .with(AlephaReactRouter)
      .with(AlephaReactI18n)
      .with(I18n)
      .with(PlanI18n);
    await alepha.start();
    await alepha.inject(I18nProvider).setLang("en");
    if (options) {
      alepha.store.set(currentProjectAtom, {
        ...projectFixture({ title: "Acme", slug: "acme" }),
        // Set here rather than through the fixture, which turns every option
        // it is not given ON, so it cannot say "never set".
        capabilities: [
          { key: "plan", enabledAt: "2026-01-01T00:00:00.000Z", options },
        ],
      });
    }
    render(
      <AlephaContext.Provider value={alepha}>
        <ProjectQuestLogAside />
      </AlephaContext.Provider>,
    );
    return alepha;
  };

  it("starts collapsed to its rail when nothing is persisted", async () => {
    const app = await mount();

    expect(app.store.get(questLogCollapsedAtom).collapsed).toBe(true);
    const rail = await screen.findByTestId("quest-log-rail");
    expect(rail).toBeDefined();
    expect(rail.className).toContain("bg-background");
    expect(screen.queryByTestId("quest-log")).toBeNull();
  });

  it("opens from the rail, and writes the choice to its cookie", async () => {
    const app = await mount();

    fireEvent.click(await screen.findByTestId("quest-log-rail"));

    expect(app.store.get(questLogCollapsedAtom).collapsed).toBe(false);
    const pane = await screen.findByTestId("quest-log");
    expect(pane).toBeDefined();
    expect(pane.className).toContain("bg-background");
    expect(pane.className).not.toContain("chrome");
    expect(decodeURIComponent(document.cookie)).toContain('"collapsed":false');
  });

  it("keeps a persisted open pane open", async () => {
    const app = await mount({ collapsed: false });

    expect(app.store.get(questLogCollapsedAtom).collapsed).toBe(false);
    const pane = await screen.findByTestId("quest-log");
    expect(pane).toBeDefined();
    expect(pane.className).toContain("bg-background");
    expect(pane.className).not.toContain("chrome");
    expect(screen.queryByTestId("quest-log-rail")).toBeNull();
  });

  it("draws neither pane nor rail for a project that hides it (#Q6487)", async () => {
    for (const collapsed of [true, false]) {
      const app = await mount({ collapsed }, { hideQuestLog: true });

      expect(screen.queryByTestId("quest-log-rail")).toBeNull();
      expect(screen.queryByTestId("quest-log")).toBeNull();
      // The reader's own state waits untouched, for the day it is shown again.
      expect(app.store.get(questLogCollapsedAtom).collapsed).toBe(collapsed);

      cleanup();
      await app.stop();
    }
  });

  it("keeps the pane for a project with the switch off, or that never set it", async () => {
    const stored: Array<Record<string, boolean>> = [
      { hideQuestLog: false },
      {},
    ];
    for (const options of stored) {
      const app = await mount({ collapsed: false }, options);

      expect(await screen.findByTestId("quest-log")).toBeDefined();

      cleanup();
      await app.stop();
    }
  });
});
