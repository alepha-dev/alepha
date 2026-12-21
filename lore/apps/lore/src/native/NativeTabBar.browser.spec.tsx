import { HapticsProvider, MemoryHapticsProvider } from "@alepha/capacitor";
import { SidebarProvider, useSidebar } from "@alepha/ui";
import { projectFixture } from "@lore/core/testing";
import {
  currentProjectAtom,
  projectCreateMenuAtom,
  ProjectShellRegistry,
} from "@lore/core/web";
import { jobsListAtom } from "@lore/prompts/web";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { Alepha } from "alepha";
import { AlephaContext, AlephaReact } from "alepha/react";
import { AlephaReactI18n } from "alepha/react/i18n";
import { AlephaReactRouter, ReactRouter } from "alepha/react/router";
import { setupJsdomMocks } from "alepha/testing/react";
import { MessageCircle, Plus, Target } from "lucide-react";
import { afterEach, beforeAll, describe, expect, it } from "vitest";

import NativeTabBar from "./NativeTabBar.tsx";

/**
 * Reads what Menu opens.
 */
const SidebarProbe = () => (
  <output data-testid="sidebar">{String(useSidebar().openMobile)}</output>
);

/**
 * Where the tabs lead, without the pages.
 */
class RecordedRouter extends ReactRouter<any> {
  public readonly pushed: unknown[][] = [];

  public override async push(...args: any[]): Promise<void> {
    this.pushed.push(args);
  }
}

describe("NativeTabBar", () => {
  beforeAll(() => setupJsdomMocks());

  let alepha: Alepha | undefined;

  afterEach(async () => {
    cleanup();
    await alepha?.stop();
    alepha = undefined;
  });

  const start = async () => {
    const app = Alepha.create({ env: { LOG_LEVEL: "silent" } })
      .with({ provide: HapticsProvider, use: MemoryHapticsProvider })
      .with({ provide: ReactRouter, use: RecordedRouter })
      .with(AlephaReact)
      .with(AlephaReactI18n)
      .with(AlephaReactRouter);
    alepha = app;
    const shell = app.inject(ProjectShellRegistry);
    shell.registerNav("plan", [
      { route: "projectQuests", labelKey: "Quests", icon: Target } as any,
    ]);
    shell.registerMode({
      key: "chat",
      labelKey: "Chat",
      icon: MessageCircle,
      order: 10,
      landingRoute: "projectChat",
      activeOn: () => false,
      enabled: () => true,
      count: () => 4,
    });
    shell.registerCreate({
      key: "quest",
      order: 0,
      labelKey: "New quest",
      icon: Plus,
      enabled: () => true,
    });
    app.inject(HapticsProvider);
    await app.start();
    app.store.set(currentProjectAtom, projectFixture({ slug: "acme" }) as any);
    render(
      <AlephaContext.Provider value={app}>
        <SidebarProvider>
          <input aria-label="field" />
          <SidebarProbe />
          <NativeTabBar />
        </SidebarProvider>
      </AlephaContext.Provider>,
    );
    return { app };
  };

  const tabs = () => document.querySelector(".lore-tabs");

  it("goes to the quests and the chat, with its count", async () => {
    const { app } = await start();
    expect(document.documentElement.hasAttribute("data-tabs")).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: /Quests/ }));
    fireEvent.click(screen.getByRole("button", { name: /Chat\s*4/ }));
    const params = { params: { projectSlug: "acme" } };
    expect(app.inject(RecordedRouter).pushed).toEqual([
      ["projectQuests", params],
      ["projectChat", params],
    ]);
    expect(app.inject(MemoryHapticsProvider).calls).toEqual([
      "selection",
      "selection",
    ]);
  });

  it("opens the create menu, the jobs and the sidebar", async () => {
    const { app } = await start();
    expect(screen.queryByText("2")).toBeNull();
    app.store.set(jobsListAtom, { open: false, shown: true, inFlight: 2 });
    fireEvent.click(await screen.findByText("2"));
    expect(app.store.get(jobsListAtom).open).toBe(true);

    fireEvent.click(document.querySelector(".lore-tab-create")!);
    expect(app.store.get(projectCreateMenuAtom).open).toBe(true);

    fireEvent.click(screen.getByRole("button", { name: /menu$/i }));
    expect(screen.getByTestId("sidebar").textContent).toBe("true");
  });

  it("leaves while a field is typed in, and comes back a moment after", async () => {
    await start();
    const field = screen.getByLabelText("field");
    act(() => field.focus());
    expect(tabs()).toBeNull();
    expect(document.documentElement.hasAttribute("data-tabs")).toBe(false);

    act(() => field.blur());
    expect(tabs()).toBeNull();
    await waitFor(() => expect(tabs()).not.toBeNull());
  });
});
