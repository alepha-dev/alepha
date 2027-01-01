import { type ButtonProps, DialogProvider } from "@alepha/ui";
import type { PromptResource } from "@lore/core/schemas";
import { projectFixture } from "@lore/core/testing";
import { BotConsent, currentProjectAtom, I18n } from "@lore/core/web";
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
import { AlephaReactRouter } from "alepha/react/router";
import { LinkProvider } from "alepha/server/links";
import { setupJsdomMocks } from "alepha/testing/react";
import { afterEach, beforeAll, describe, it } from "vitest";

import { PromptsI18n } from "../../services/PromptsI18n.ts";
import PromptPinsMenu from "./PromptPinsMenu.tsx";

const INVESTIGATE = {
  name: "investigate-error",
  builtin: true,
  title: "Investigate error",
  description: "",
  args: [{ name: "error", type: "error" }],
  text: "Investigate {{error.reference}}",
  source: "read",
  enabled: true,
  permission: "error:read",
  timeoutSeconds: 600,
  on: "manual",
  maxRunsPerHour: 6,
  maxRunsPerDay: 48,
  concurrency: "unique",
  pins: ["error"],
} as unknown as PromptResource;

class FakeLinks extends LinkProvider {
  /**
   * The project's prompts, set per test.
   */
  public static prompts: PromptResource[] = [INVESTIGATE];
  public static asked: string[] = [];

  override client(): any {
    const answers: Record<string, () => unknown> = {
      listPromptTitles: () => ({ items: FakeLinks.prompts }),
      listPromptHosts: () => ({ hosts: ["desktop"] }),
    };
    return new Proxy(
      {},
      {
        get: (_target, name: string) =>
          Object.assign(
            async () => {
              FakeLinks.asked.push(name);
              return answers[name]?.() ?? { items: [] };
            },
            { can: () => true },
          ),
      },
    );
  }
}

const REASON = "No agent reads this error until a member trusts it";

/**
 * The robot button on an item no prompt may run on (#Q4471): an error no
 * member trusted. It stays, disabled, with the reason: absent, it would
 * read as a page with no prompt.
 */
describe("PromptPinsMenu on a blocked item", () => {
  beforeAll(() => {
    setupJsdomMocks();
  });

  let alepha: Alepha | undefined;

  afterEach(async () => {
    cleanup();
    await alepha?.stop();
    alepha = undefined;
    FakeLinks.prompts = [INVESTIGATE];
    FakeLinks.asked = [];
  });

  const mount = async (
    blocked?: string,
    size?: ButtonProps["size"],
    permissions?: string[],
  ) => {
    alepha = Alepha.create()
      .with(AlephaLogger)
      .with(AlephaDateTime)
      .with({ provide: LinkProvider, use: FakeLinks })
      .with(AlephaReact)
      .with(AlephaReactI18n)
      .with(AlephaReactRouter);
    alepha.inject(I18n);
    alepha.inject(PromptsI18n);
    alepha.inject(BotConsent);
    await alepha.start();
    await alepha.inject(I18nProvider).setLang("en");
    alepha.store.set(currentProjectAtom, {
      ...projectFixture(permissions ? { permissions } : {}),
      slug: "acme",
    } as never);
    render(
      <AlephaContext.Provider value={alepha}>
        <DialogProvider>
          <PromptPinsMenu
            page="error"
            item={{ type: "error", value: "42", status: "open" }}
            blocked={blocked}
            size={size}
          />
        </DialogProvider>
      </AlephaContext.Provider>,
    );
    await waitFor(() => {
      if (!FakeLinks.asked.includes("listPromptTitles")) {
        throw new Error("the prompts are not read yet");
      }
    });
  };

  it("draws the button enabled on an item a prompt may run on", async ({
    expect,
  }) => {
    await mount();
    const button = await screen.findByTestId("pinned-prompts");
    expect(button.hasAttribute("disabled")).toBe(false);
    expect(screen.queryByTestId("pinned-prompts-blocked")).toBeNull();
  });

  it("lists Run and Copy of each prompt in one flat menu, with no Manage prompts (#Q6806)", async ({
    expect,
  }) => {
    await mount();
    fireEvent.click(await screen.findByTestId("pinned-prompts"));
    await waitFor(() => {
      const items = [...document.querySelectorAll('[role="menuitem"]')].map(
        (it) => (it.textContent ?? "").trim(),
      );
      expect(items).toEqual([
        'Run "Investigate error"',
        'Copy "Investigate error"',
      ]);
    });
    // Each with its icon.
    for (const item of document.querySelectorAll('[role="menuitem"]')) {
      expect(item.querySelector("svg")).not.toBeNull();
    }
  });

  it("leaves Run out without the prompt's permission, and keeps Copy (#Q6806)", async ({
    expect,
  }) => {
    await mount(undefined, undefined, ["project:read"]);
    fireEvent.click(await screen.findByTestId("pinned-prompts"));
    await waitFor(() => {
      const items = [...document.querySelectorAll('[role="menuitem"]')].map(
        (it) => (it.textContent ?? "").trim(),
      );
      expect(items).toEqual(['Copy "Investigate error"']);
    });
  });

  it("draws it disabled, named by its reason, on a blocked item", async ({
    expect,
  }) => {
    await mount(REASON);
    const button = await screen.findByTestId("pinned-prompts");
    expect(button.hasAttribute("disabled")).toBe(true);
    expect(button.getAttribute("aria-label")).toBe(REASON);
    expect(screen.getByTestId("pinned-prompts-blocked")).toBeTruthy();
  });

  it("draws nothing on a page no prompt is pinned to, blocked or not", async ({
    expect,
  }) => {
    FakeLinks.prompts = [];
    await mount(REASON);
    expect(screen.queryByTestId("pinned-prompts")).toBeNull();
  });

  it("reuses the cached light list and never calls listPrompts across navigations (#Q4964)", async ({
    expect,
  }) => {
    await mount();
    await screen.findByTestId("pinned-prompts");
    expect(FakeLinks.asked).not.toContain("listPrompts");
    expect(
      FakeLinks.asked.filter((name) => name === "listPromptTitles"),
    ).toHaveLength(1);
    expect(
      FakeLinks.asked.filter((name) => name === "listPromptHosts"),
    ).toHaveLength(1);

    // Unmount and remount inside the same Alepha container (simulating page navigation).
    cleanup();
    render(
      <AlephaContext.Provider value={alepha!}>
        <DialogProvider>
          <PromptPinsMenu
            page="error"
            item={{ type: "error", value: "99", status: "open" }}
          />
        </DialogProvider>
      </AlephaContext.Provider>,
    );
    await screen.findByTestId("pinned-prompts");
    expect(FakeLinks.asked).not.toContain("listPrompts");
    expect(
      FakeLinks.asked.filter((name) => name === "listPromptTitles"),
    ).toHaveLength(1);
    expect(
      FakeLinks.asked.filter((name) => name === "listPromptHosts"),
    ).toHaveLength(1);
  });

  it("shows Land pull requests instead of Work on epic on a landing epic view (#Q5401)", async ({
    expect,
  }) => {
    const workEpic = {
      ...INVESTIGATE,
      name: "work-epic",
      title: "Work on epic",
      args: [
        {
          name: "epic",
          type: "epic",
          accepts: ["ready", "in_progress", "landing"],
        },
      ],
      pins: ["epic"],
      pinStatuses: { epic: ["ready", "in_progress"] },
    } as unknown as PromptResource;
    const landPullRequests = {
      ...INVESTIGATE,
      name: "land",
      title: "Land pull requests",
      args: [],
      pins: ["epic"],
      pinStatuses: { epic: ["landing"] },
    } as unknown as PromptResource;
    FakeLinks.prompts = [workEpic, landPullRequests];

    alepha = Alepha.create()
      .with(AlephaLogger)
      .with(AlephaDateTime)
      .with({ provide: LinkProvider, use: FakeLinks })
      .with(AlephaReact)
      .with(AlephaReactI18n)
      .with(AlephaReactRouter);
    alepha.inject(I18n);
    alepha.inject(PromptsI18n);
    alepha.inject(BotConsent);
    await alepha.start();
    await alepha.inject(I18nProvider).setLang("en");
    alepha.store.set(currentProjectAtom, {
      ...projectFixture(),
      slug: "acme",
    } as never);

    render(
      <AlephaContext.Provider value={alepha}>
        <DialogProvider>
          <PromptPinsMenu
            page="epic"
            item={{ type: "epic", value: "7", status: "landing" }}
          />
        </DialogProvider>
      </AlephaContext.Provider>,
    );
    const button = await screen.findByTestId("pinned-prompts");
    fireEvent.click(button);
    await waitFor(() => {
      const items = [...document.querySelectorAll('[role="menuitem"]')].map(
        (it) => (it.textContent ?? "").trim(),
      );
      expect(items).toContain('Copy "Land pull requests"');
      expect(items).not.toContain('Copy "Work on epic"');
    });

    cleanup();
    render(
      <AlephaContext.Provider value={alepha}>
        <DialogProvider>
          <PromptPinsMenu
            page="epic"
            item={{ type: "epic", value: "7", status: "ready" }}
          />
        </DialogProvider>
      </AlephaContext.Provider>,
    );
    const readyButton = await screen.findByTestId("pinned-prompts");
    fireEvent.click(readyButton);
    await waitFor(() => {
      const items = [...document.querySelectorAll('[role="menuitem"]')].map(
        (it) => (it.textContent ?? "").trim(),
      );
      expect(items).toContain('Copy "Work on epic"');
      expect(items).not.toContain('Copy "Land pull requests"');
    });
  });

  it("disables Run job on a prompt named in item.blockedPrompts while keeping Review Epic runnable (#Q5411)", async ({
    expect,
  }) => {
    const reviewEpic = {
      ...INVESTIGATE,
      name: "review-epic",
      title: "Review Epic",
      args: [{ name: "epic", type: "epic", accepts: ["draft", "ready"] }],
      pins: ["epic"],
    } as unknown as PromptResource;
    const workEpic = {
      ...INVESTIGATE,
      name: "work-epic",
      title: "Work on epic",
      args: [{ name: "epic", type: "epic", accepts: ["ready", "in_progress"] }],
      pins: ["epic"],
    } as unknown as PromptResource;
    FakeLinks.prompts = [reviewEpic, workEpic];

    alepha = Alepha.create()
      .with(AlephaLogger)
      .with(AlephaDateTime)
      .with({ provide: LinkProvider, use: FakeLinks })
      .with(AlephaReact)
      .with(AlephaReactI18n)
      .with(AlephaReactRouter);
    alepha.inject(I18n);
    alepha.inject(PromptsI18n);
    alepha.inject(BotConsent);
    await alepha.start();
    await alepha.inject(I18nProvider).setLang("en");
    alepha.store.set(currentProjectAtom, {
      ...projectFixture(),
      slug: "acme",
    } as never);
    render(
      <AlephaContext.Provider value={alepha}>
        <DialogProvider>
          <PromptPinsMenu
            page="epic"
            item={{
              type: "epic",
              value: "218",
              status: "ready",
              blockedPrompts: { "work-epic": "Blocked by Epic 217" },
            }}
          />
        </DialogProvider>
      </AlephaContext.Provider>,
    );
    const button = await screen.findByTestId("pinned-prompts");
    expect(button.hasAttribute("disabled")).toBe(false);
    fireEvent.click(button);

    const findMenuItem = (matcher: string | RegExp) =>
      waitFor(() => {
        const found = [...document.querySelectorAll('[role="menuitem"]')].find(
          (it) => {
            const text = (it.textContent ?? "").trim();
            return typeof matcher === "string"
              ? text === matcher
              : matcher.test(text);
          },
        );
        if (!found) throw new Error(`no menu item ${matcher}`);
        return found as HTMLElement;
      });

    // One flat menu (#Q6806): Run and Copy per prompt, no submenu.
    const blockedRun = await findMenuItem(/^Run "Work on epic"/);
    expect(blockedRun.textContent).toContain("Blocked by Epic 217");
    expect(blockedRun.hasAttribute("data-disabled")).toBe(true);
    expect(
      (await findMenuItem('Copy "Work on epic"')).hasAttribute("data-disabled"),
    ).toBe(false);

    const run = await findMenuItem('Run "Review Epic"');
    expect(run.hasAttribute("data-disabled")).toBe(false);
    expect(document.querySelector('[role="menu"] [aria-haspopup]')).toBeNull();
    const items = [...document.querySelectorAll('[role="menuitem"]')].map(
      (it) => (it.textContent ?? "").trim(),
    );
    expect(items).toEqual([
      'Run "Review Epic"',
      'Copy "Review Epic"',
      'Run "Work on epic"Blocked by Epic 217',
      'Copy "Work on epic"',
    ]);
  });

  it("defaults to icon size (size-8) and forwards custom sizes to active buttons (#Q5618)", async ({
    expect,
  }) => {
    await mount();
    const defaultBtn = await screen.findByTestId("pinned-prompts");
    expect(defaultBtn.className).toContain("size-8");

    cleanup();
    render(
      <AlephaContext.Provider value={alepha!}>
        <DialogProvider>
          <PromptPinsMenu
            page="error"
            item={{ type: "error", value: "42", status: "open" }}
            size="icon-lg"
          />
        </DialogProvider>
      </AlephaContext.Provider>,
    );
    const largeBtn = await screen.findByTestId("pinned-prompts");
    expect(largeBtn.className).toContain("size-9");
  });

  it("forwards custom sizes to blocked buttons (#Q5618)", async ({
    expect,
  }) => {
    await mount(REASON, "icon-lg");
    const blockedLargeBtn = await screen.findByTestId("pinned-prompts");
    expect(blockedLargeBtn.className).toContain("size-9");
    expect(blockedLargeBtn.hasAttribute("disabled")).toBe(true);

    cleanup();
    render(
      <AlephaContext.Provider value={alepha!}>
        <DialogProvider>
          <PromptPinsMenu
            page="error"
            item={{ type: "error", value: "42", status: "open" }}
            blocked={REASON}
            size="icon-sm"
          />
        </DialogProvider>
      </AlephaContext.Provider>,
    );
    const blockedSmallBtn = await screen.findByTestId("pinned-prompts");
    expect(blockedSmallBtn.className).toContain("size-7");
    expect(blockedSmallBtn.hasAttribute("disabled")).toBe(true);
  });
});
