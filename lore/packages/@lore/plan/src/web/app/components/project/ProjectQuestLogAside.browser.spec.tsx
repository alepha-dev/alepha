import { I18n } from "@lore/core/web";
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

  const mount = async (persisted?: { collapsed: boolean }) => {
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
});
