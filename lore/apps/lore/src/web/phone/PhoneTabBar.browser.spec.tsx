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
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { PhoneScroll } from "./PhoneScroll.ts";
import PhoneTabBar from "./PhoneTabBar.tsx";
import { PhoneTouch } from "./PhoneTouch.ts";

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

class RecordedTouch extends PhoneTouch {
  public readonly calls: string[] = [];

  public override selection(): void {
    this.calls.push("selection");
  }

  public override open(): void {
    this.calls.push("open");
  }
}

class RecordedScroll extends PhoneScroll {
  public tops = 0;

  public override toTop(): void {
    this.tops += 1;
  }
}

describe("PhoneTabBar", () => {
  beforeAll(() => setupJsdomMocks());

  // The window's width, as `useIsMobile` reads it.
  let phone = true;
  const matchMedia = window.matchMedia;
  beforeEach(() => {
    phone = true;
    window.matchMedia = ((query: string) => ({
      matches: phone && query.includes("max-width"),
      addEventListener: () => {},
      removeEventListener: () => {},
    })) as unknown as typeof window.matchMedia;
  });

  let alepha: Alepha | undefined;

  afterEach(async () => {
    cleanup();
    window.matchMedia = matchMedia;
    await alepha?.stop();
    alepha = undefined;
  });

  const start = async () => {
    const app = Alepha.create({ env: { LOG_LEVEL: "silent" } })
      .with({ provide: PhoneTouch, use: RecordedTouch })
      .with({ provide: PhoneScroll, use: RecordedScroll })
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
    await app.start();
    app.store.set(currentProjectAtom, projectFixture({ slug: "acme" }) as any);
    render(
      <AlephaContext.Provider value={app}>
        <SidebarProvider>
          <input aria-label="field" />
          <SidebarProbe />
          <PhoneTabBar />
        </SidebarProvider>
      </AlephaContext.Provider>,
    );
    return { app };
  };

  const tabs = () => document.querySelector(".lore-tabs");
  const room = () => document.querySelector(".lore-tabs-room");

  it("goes to the quests and the chat, with its count", async () => {
    const { app } = await start();
    expect(room()?.hasAttribute("data-typing")).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: /Quests/ }));
    fireEvent.click(screen.getByRole("button", { name: /Chat\s*4/ }));
    const params = { params: { projectSlug: "acme" } };
    expect(app.inject(RecordedRouter).pushed).toEqual([
      ["projectQuests", params],
      ["projectChat", params],
    ]);
    expect(app.inject(RecordedTouch).calls).toEqual(["selection", "selection"]);
  });

  it("goes to the top from the tab's first page, and back to it from a quest", async () => {
    const { app } = await start();
    // The store tells its readers in a later microtask.
    const at = (name: string) =>
      act(async () => {
        app.store.set("alepha.react.router.state", {
          ...app.store.get("alepha.react.router.state"),
          name,
        } as any);
      });
    const router = app.inject(RecordedRouter);
    const scroll = app.inject(RecordedScroll);

    await at("projectQuests");
    fireEvent.click(screen.getByRole("button", { name: /Quests/ }));
    expect(scroll.tops).toBe(1);
    expect(router.pushed).toEqual([]);

    await at("projectQuest");
    fireEvent.click(screen.getByRole("button", { name: /Quests/ }));
    expect(scroll.tops).toBe(1);
    expect(router.pushed).toEqual([
      ["projectQuests", { params: { projectSlug: "acme" } }],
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

  it("keeps its place and draws nothing where the sidebar shows", async () => {
    phone = false;
    await start();
    expect(room()).not.toBeNull();
    expect(tabs()).toBeNull();
  });

  it("leaves while a field is typed in, and comes back a moment after", async () => {
    await start();
    const field = screen.getByLabelText("field");
    act(() => field.focus());
    expect(tabs()).toBeNull();
    expect(room()?.hasAttribute("data-typing")).toBe(true);

    act(() => field.blur());
    expect(tabs()).toBeNull();
    await waitFor(() => expect(tabs()).not.toBeNull());
  });

  it("waits for the finger to lift before it comes back, so a tap clicks what it pressed (#Q6319)", async () => {
    await start();
    const field = screen.getByLabelText("field");
    // Longer than the bar waits after a field is left.
    const held = () =>
      act(() => new Promise((resolve) => setTimeout(resolve, 500)));

    // Pressed after the field was left, the bar already on its way back.
    act(() => field.focus());
    act(() => field.blur());
    fireEvent.pointerDown(document.body);
    await held();
    expect(tabs()).toBeNull();
    fireEvent.pointerUp(document.body);
    expect(tabs()).toBeNull();
    await waitFor(() => expect(tabs()).not.toBeNull());

    // Left by the press itself, which then becomes a scroll.
    act(() => field.focus());
    fireEvent.pointerDown(document.body);
    act(() => field.blur());
    await held();
    expect(tabs()).toBeNull();
    fireEvent.pointerCancel(document.body);
    await waitFor(() => expect(tabs()).not.toBeNull());
  });

  it("comes back when the field left with its page, which no event says", async () => {
    const view = new EventTarget();
    vi.stubGlobal("visualViewport", view);
    try {
      await start();
      const field = document.createElement("textarea");
      document.body.append(field);
      act(() => field.focus());
      expect(tabs()).toBeNull();

      // WebKit sends no focusout for a field taken out of the page.
      const silent = (event: Event) => event.stopImmediatePropagation();
      window.addEventListener("focusout", silent, true);
      field.remove();
      window.removeEventListener("focusout", silent, true);
      act(() => {
        view.dispatchEvent(new Event("resize"));
      });
      await waitFor(() => expect(tabs()).not.toBeNull());
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("stays away while the button beside the field is tapped", async () => {
    await start();
    act(() => screen.getByLabelText("field").focus());

    // The press moves the focus to the button, before the click.
    const send = document.createElement("button");
    document.body.append(send);
    act(() => send.focus());
    expect(tabs()).toBeNull();

    await waitFor(() => expect(tabs()).not.toBeNull());
    send.remove();
  });
});
