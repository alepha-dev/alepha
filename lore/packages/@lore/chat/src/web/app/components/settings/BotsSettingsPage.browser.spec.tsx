import { DialogProvider, TooltipProvider } from "@alepha/ui";
import { projectFixture, virtualClientFake } from "@lore/core/testing";
import {
  currentProjectAtom,
  I18n,
  preloadMarkdownEditor,
} from "@lore/core/web";
import {
  cleanup,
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
import {
  AlephaReactRouter,
  ReactRouter,
  type ReactRouterState,
} from "alepha/react/router";
import { ValidationError } from "alepha/server";
import { LinkProvider } from "alepha/server/links";
import { setupJsdomMocks } from "alepha/testing/react";
import { afterEach, beforeAll, describe, it } from "vitest";

import type { BotResource } from "../../../../api/schemas/botResourceSchema.ts";
import { ChatI18n } from "../../services/ChatI18n.ts";
import BotPage from "./BotPage.tsx";
import BotsSettingsPage from "./BotsSettingsPage.tsx";

// The lazy editor chunk, loaded before any spec waits on the page.
preloadMarkdownEditor();

const CREATOR_ID = crypto.randomUUID();

const JARVIS: BotResource = {
  id: crypto.randomUUID(),
  handle: "jarvis",
  name: "Jarvis",
  builtin: false,
  sprite: "inky",
  hostSlug: "agent-1",
  agentAccountName: "claude-main",
  model: "claude-haiku-5-5",
  source: "read",
  createdBy: CREATOR_ID,
  prePrompt: "Check things.",
};
const LORE: BotResource = {
  id: "lore",
  handle: "lore",
  name: "Lore",
  builtin: true,
  mode: "interactive",
  sprite: "lore",
  overridden: false,
  source: "none",
};
const JOB: BotResource = {
  id: "runner",
  handle: "runner",
  name: "Runner",
  builtin: true,
  mode: "job",
  sprite: "runner",
  overridden: true,
  model: "claude-haiku-5-5",
  prePrompt: "Be terse.",
};

/**
 * Stands in for the HTTP client (never `vi.mock`): the list, and a create
 * that refuses `lore` on its field as the server does.
 */
class FakeLinkProvider extends LinkProvider {
  public static enabled = true;
  public static items: BotResource[] = [LORE, JARVIS];
  public static tools: string[] = ["quest_list", "quest_get", "search"];
  public created: unknown[] = [];
  public updated: unknown[] = [];
  public deleted: string[] = [];
  public reset: string[] = [];

  // matches the real client's own loose virtual-action shape
  override client(): any {
    return virtualClientFake({
      listBots: async () => ({
        items: FakeLinkProvider.items,
        enabled: FakeLinkProvider.enabled,
        tools: FakeLinkProvider.tools,
      }),
      listProjectAgentHosts: async () => ({
        items: [
          {
            id: crypto.randomUUID(),
            slug: "agent-1",
            default: true,
            agents: ["claude", "copilot"],
            tools: [],
            maxChatJobs: 4,
          },
        ],
      }),
      listAgentAccounts: async () => ({
        items: [
          {
            id: crypto.randomUUID(),
            name: "claude-main",
            agent: "claude",
            kind: "subscription",
            isDefault: true,
          },
        ],
      }),
      getProjectUsers: async () => [
        {
          id: CREATOR_ID,
          username: "alice",
          firstName: "Alice",
          lastName: "Smith",
        },
      ],
      getBot: async (config: { params: { botId: string } }) => {
        const found = FakeLinkProvider.items.find(
          (it) =>
            it.id === config.params.botId || it.handle === config.params.botId,
        );
        if (!found) throw new Error("Bot not found");
        return found;
      },
      updateBot: async (config: { body: Record<string, unknown> }) => {
        this.updated.push(config.body);
        return { ...JARVIS, ...config.body };
      },
      createBot: async (config: { body: { name: string } }) => {
        if (config.body.name.toLowerCase() === "lore") {
          const message = "@lore is the built-in agent";
          throw new ValidationError(
            { part: "body", issues: [{ path: "/name", message }] },
            { message },
          );
        }
        this.created.push(config.body);
        return { ...JARVIS, ...config.body };
      },
      resetBot: async (config: { params: { botId: string } }) => {
        this.reset.push(config.params.botId);
        return { ...JOB, overridden: false, model: undefined };
      },
      deleteBot: async (config: { params: { botId: string } }) => {
        this.deleted.push(config.params.botId);
        return { ok: true };
      },
    });
  }
}

/**
 * The router's state on a bot's page, `/acme/settings/bots/<botId>`.
 */
const botRoute = (botId: string): ReactRouterState =>
  ({
    name: "projectSettingsBot",
    url: new URL(`https://example.app/acme/settings/bots/${botId}`),
    params: { projectSlug: "acme", botId },
    query: {},
    meta: {},
    layers: [],
  }) as unknown as ReactRouterState;

describe("Settings > Bots (#Q5502, #Q5863)", () => {
  let alepha: Alepha | undefined;
  let pushed: Array<{ target: string; options?: unknown }> = [];

  beforeAll(() => {
    setupJsdomMocks();
  });

  afterEach(async () => {
    cleanup();
    await alepha?.stop();
    alepha = undefined;
    pushed = [];
    FakeLinkProvider.enabled = true;
    FakeLinkProvider.items = [LORE, JARVIS];
  });

  /**
   * The list, or (`botId`) one bot's page, with a router that records where
   * it was sent.
   */
  const mount = async (
    permissions: string[] = ["*"],
    options: { waitRows?: boolean; botId?: string } = {},
  ) => {
    alepha = Alepha.create()
      .with(AlephaLogger)
      .with(AlephaDateTime)
      .with({ provide: LinkProvider, use: FakeLinkProvider })
      .with(AlephaReact)
      .with(AlephaReactRouter)
      .with(AlephaReactI18n)
      .with(I18n)
      .with(ChatI18n);
    await alepha.start();
    await alepha.inject(I18nProvider).setLang("en");
    alepha.store.set(
      currentProjectAtom,
      projectFixture({ slug: "acme", capabilities: ["chat"], permissions }),
    );
    if (options.botId) {
      alepha.store.set("alepha.react.router.state", botRoute(options.botId));
    }
    const router = alepha.inject(ReactRouter);
    router.push = (async (target: string, pushOptions?: unknown) => {
      pushed.push({ target: String(target), options: pushOptions });
    }) as typeof router.push;
    render(
      <AlephaContext.Provider value={alepha}>
        <TooltipProvider>
          <DialogProvider>
            {options.botId ? <BotPage /> : <BotsSettingsPage />}
          </DialogProvider>
        </TooltipProvider>
      </AlephaContext.Provider>,
    );
    if (!options.botId && options.waitRows !== false) {
      await screen.findAllByTestId("bot-row");
    }
    if (options.botId) {
      await screen.findByTestId("bot-page");
    }
    return alepha.inject(FakeLinkProvider);
  };

  const openPage = async (botId: string, permissions: string[] = ["*"]) => {
    const fake = await mount(permissions, { botId });
    await screen.findByTestId("bot-section-engine");
    return fake;
  };

  const tableRowOf = (handle: string) => {
    const marker = screen
      .getAllByTestId("bot-row")
      .find((it) => it.getAttribute("data-handle") === handle);
    return marker?.closest("tr") as HTMLElement;
  };

  const openRowMenu = async (handle: string) => {
    fireEvent.click(
      within(tableRowOf(handle)).getByRole("button", { name: /row actions/i }),
    );
    return await waitFor(() => {
      const found = [...document.querySelectorAll('[role="menuitem"]')];
      if (found.length === 0) throw new Error("row menu not open yet");
      return found;
    });
  };

  const pageOf = (botId: string) => ({
    target: "projectSettingsBot",
    options: { params: { projectSlug: "acme", botId } },
  });

  it("renders rich columns in a DataTable for built-in and custom bots", async ({
    expect,
  }) => {
    await mount();

    const rows = screen.getAllByTestId("bot-row");
    expect(rows.map((it) => it.getAttribute("data-handle"))).toEqual([
      "lore",
      "jarvis",
    ]);

    const loreRow = tableRowOf("lore");
    expect(loreRow.textContent).toContain("built-in");
    expect(loreRow.textContent).toContain("Lore");
    expect(loreRow.textContent).toContain("None");
    // A built-in is edited, never deleted (#E240); one never changed has
    // nothing to reset.
    const loreItems = await openRowMenu("lore");
    expect(loreItems.map((it) => it.textContent)).toEqual(["Edit"]);
    fireEvent.keyDown(document.activeElement ?? document.body, {
      key: "Escape",
    });

    const jarvisRow = tableRowOf("jarvis");
    expect(jarvisRow.textContent).toContain("Jarvis");
    expect(jarvisRow.textContent).toContain("agent-1");
    expect(jarvisRow.textContent).toContain("claude-main");
    expect(jarvisRow.textContent).toContain("claude-haiku-5-5");
    expect(jarvisRow.textContent).toContain("Read");
    expect(jarvisRow.textContent).toContain("Alice Smith");
  });

  it("filters bots by search query (including @handle) and facet filters in the DataTable toolbar", async ({
    expect,
  }) => {
    await mount();

    const search = screen.getByPlaceholderText("Search bots...");
    fireEvent.change(search, { target: { value: "@jarvis" } });

    await waitFor(() =>
      expect(
        screen
          .getAllByTestId("bot-row")
          .map((it) => it.getAttribute("data-handle")),
      ).toEqual(["jarvis"]),
    );

    fireEvent.change(search, { target: { value: "nonexistent-bot" } });
    await screen.findByText("No bot matches these filters.");

    fireEvent.change(search, { target: { value: "" } });
    await waitFor(() =>
      expect(screen.getAllByTestId("bot-row")).toHaveLength(2),
    );

    const pick = async (filter: string, option: string) => {
      if (!screen.queryByRole("combobox", { name: filter })) {
        fireEvent.keyDown(screen.getByRole("button", { name: "Add filters" }), {
          key: "ArrowDown",
        });
        const menu = await screen.findByRole("menu");
        fireEvent.click(
          within(menu).getByRole("menuitem", {
            name: new RegExp(`^${filter}`),
          }),
        );
      } else {
        fireEvent.keyDown(screen.getByRole("combobox", { name: filter }), {
          key: "ArrowDown",
        });
      }
      fireEvent.click(await screen.findByRole("option", { name: option }));
      fireEvent.keyDown(document.activeElement ?? document.body, {
        key: "Escape",
      });
    };

    // Filter by Type = Built-in -> only @lore remains.
    await pick("Type", "Built-in");
    await waitFor(() =>
      expect(
        screen
          .getAllByTestId("bot-row")
          .map((it) => it.getAttribute("data-handle")),
      ).toEqual(["lore"]),
    );

    // Clear Type filter, then filter by Source = Read -> only @jarvis remains.
    await pick("Type", "Built-in");
    await waitFor(() =>
      expect(screen.getAllByTestId("bot-row")).toHaveLength(2),
    );
    await pick("Source", "Read");
    await waitFor(() =>
      expect(
        screen
          .getAllByTestId("bot-row")
          .map((it) => it.getAttribute("data-handle")),
      ).toEqual(["jarvis"]),
    );

    // Filter by Host and Account facets as well.
    await pick("Host", "agent-1");
    await pick("Account", "claude-main");
    await waitFor(() =>
      expect(
        screen
          .getAllByTestId("bot-row")
          .map((it) => it.getAttribute("data-handle")),
      ).toEqual(["jarvis"]),
    );
  });

  it("links an agent's memory folio from its row (#Q4612)", async ({
    expect,
  }) => {
    FakeLinkProvider.items = [
      { ...LORE, memoryFolioId: crypto.randomUUID(), memoryFolioShortId: 7 },
      { ...JARVIS, memoryFolioId: crypto.randomUUID(), memoryFolioShortId: 12 },
    ];
    await mount();

    const memoryOf = (handle: string) =>
      within(tableRowOf(handle)).getByTestId("bot-memory");
    // A built-in's as a project bot's (#Q5993).
    expect(memoryOf("lore").getAttribute("href")).toMatch(/\/folios\/7$/);
    expect(memoryOf("jarvis").textContent).toBe("Memory");
    expect(memoryOf("jarvis").getAttribute("href")).toMatch(/\/folios\/12$/);
  });

  it("hides create, edit and delete without bot:manage", async ({ expect }) => {
    await mount(["project:read", "chat:read", "chat:write"]);

    expect(screen.queryByRole("button", { name: "New bot" })).toBeNull();
    expect(
      within(tableRowOf("jarvis")).queryByRole("button", {
        name: /row actions/i,
      }),
    ).toBeNull();
  });

  it("opens a bot's own page from its row and from Edit, a built-in by its handle", async ({
    expect,
  }) => {
    await mount();

    // The name is a real link to the page, for a new tab.
    expect(
      within(tableRowOf("jarvis"))
        .getByTestId("bot-row-link")
        .getAttribute("href"),
    ).toBe(`/acme/settings/bots/${JARVIS.id}`);
    expect(
      within(tableRowOf("lore"))
        .getByTestId("bot-row-link")
        .getAttribute("href"),
    ).toBe("/acme/settings/bots/lore");
    // The rest of the row opens it too.
    fireEvent.click(within(tableRowOf("jarvis")).getByText("agent-1"));
    expect(pushed).toContainEqual(pageOf(JARVIS.id));

    const items = await openRowMenu("lore");
    fireEvent.click(items.find((it) => it.textContent === "Edit")!);
    expect(pushed).toContainEqual(pageOf("lore"));
    // No dialog edits a bot any more.
    expect(screen.queryByTestId("bot-form")).toBeNull();
  });

  it("creates a bot from a sprite and a name alone, then opens its page", async ({
    expect,
  }) => {
    const fake = await mount();

    fireEvent.click(screen.getByRole("button", { name: "New bot" }));
    const dialog = await screen.findByTestId("bot-create-dialog");
    // Only what it is known by: the engine, tools and persona are its page's.
    expect(within(dialog).getByTestId("bot-sprite-picker")).toBeTruthy();
    expect(within(dialog).queryByTestId("bot-host")).toBeNull();
    expect(within(dialog).queryByTestId("bot-tools")).toBeNull();
    expect(within(dialog).queryByTestId("bot-preprompt")).toBeNull();

    const name = within(dialog).getByTestId("bot-name").querySelector("input")!;
    fireEvent.change(name, { target: { value: "Alfred" } });
    fireEvent.click(within(dialog).getByTestId("bot-sprite-option-quack"));
    fireEvent.click(within(dialog).getByTestId("bot-save"));

    await waitFor(() => expect(fake.created).toHaveLength(1));
    expect(fake.created[0]).toMatchObject({ name: "Alfred", sprite: "quack" });
    await waitFor(() => expect(pushed).toContainEqual(pageOf(JARVIS.id)));
    await waitFor(() =>
      expect(screen.queryByTestId("bot-create-dialog")).toBeNull(),
    );
  });

  it("shows a refused name under its field", async ({ expect }) => {
    const fake = await mount();

    fireEvent.click(screen.getByRole("button", { name: "New bot" }));
    const name = (await screen.findByTestId("bot-name")).querySelector(
      "input",
    )!;
    fireEvent.change(name, { target: { value: "Lore" } });
    fireEvent.click(screen.getByTestId("bot-save"));

    await waitFor(() =>
      expect(screen.getByTestId("bot-name").textContent).toContain(
        "@lore is the built-in agent",
      ),
    );
    expect(fake.created).toEqual([]);
    expect(pushed).toEqual([]);
  });

  it("lays a bot's page out in sections, with host, account, model, source and the ai:chat read notice (#Q4891)", async ({
    expect,
  }) => {
    await openPage(JARVIS.id);

    const page = screen.getByTestId("bot-page");
    expect(page.getAttribute("data-slot")).toBe("config-layout");
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe(
      "Jarvis",
    );
    expect(page.textContent).toContain("@jarvis");
    expect(
      screen.getAllByRole("heading", { level: 2 }).map((it) => it.textContent),
    ).toEqual(["Identity", "Engine", "Tools", "Persona and playbook"]);

    expect(screen.getByTestId("bot-host").textContent).toContain("Agent host");
    expect(screen.getByTestId("bot-account").textContent).toContain(
      "Agent account",
    );
    expect(screen.getByTestId("bot-model").textContent).toContain("Model");
    const source = screen.getByTestId("bot-source");
    expect(source.textContent).toContain("Source");
    expect(source.textContent).toContain("ai:chat");
    // A custom bot is deleted, never reset.
    expect(screen.getByTestId("bot-delete")).toBeTruthy();
    expect(screen.queryByTestId("bot-reset")).toBeNull();

    // A phone's way back, hidden from `sm` where the breadcrumb shows (#Q5900).
    expect(page.className).toContain(
      "sm:[&_[data-slot=config-layout-back]]:hidden",
    );
    fireEvent.click(screen.getByRole("link", { name: "Bots" }));
    expect(pushed).toContainEqual({
      target: "projectSettingsBots",
      options: { params: { projectSlug: "acme" } },
    });
  });

  it("saves the tools a bot declares from its page (#Q4430)", async ({
    expect,
  }) => {
    FakeLinkProvider.items = [
      LORE,
      { ...JARVIS, tools: ["quest_list", "quest_get"] },
    ];
    const fake = await openPage(JARVIS.id);

    const field = screen.getByTestId("bot-tools");
    expect(field.textContent).toContain("2 tools");
    fireEvent.click(screen.getByTestId("bot-save"));

    await waitFor(() => expect(fake.updated).toHaveLength(1));
    expect(fake.updated[0]).toMatchObject({
      tools: ["quest_list", "quest_get"],
    });
    // Saved, the page stays as it was: no skeleton, the form still there.
    // The same form, never remounted.
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(screen.getByTestId("bot-page").hasAttribute("data-loading")).toBe(
      false,
    );
    expect(screen.getByTestId("bot-tools")).toBe(field);
  });

  it("clears host, agentAccount, and model to null (#Q5516)", async ({
    expect,
  }) => {
    const fake = await openPage(JARVIS.id);

    for (const id of ["bot-host", "bot-account", "bot-model"]) {
      fireEvent.click(
        screen
          .getByTestId(id)
          .querySelector('[data-slot="control-clear"]') as HTMLElement,
      );
    }
    fireEvent.click(screen.getByTestId("bot-save"));

    await waitFor(() => expect(fake.updated).toHaveLength(1));
    expect(JSON.parse(JSON.stringify(fake.updated[0]))).toMatchObject({
      host: null,
      agentAccount: null,
      model: null,
    });
  });

  it("picks a bot's sprite from the 15-sprite grid (#Q5811)", async ({
    expect,
  }) => {
    const fake = await openPage(JARVIS.id);

    const picker = screen.getByTestId("bot-sprite-picker");
    const options = within(picker).getAllByRole("radio");
    expect(options).toHaveLength(15);
    const checked = () =>
      options
        .filter((it) => it.getAttribute("aria-checked") === "true")
        .map((it) => it.getAttribute("aria-label"));
    expect(checked()).toEqual(["inky"]);
    expect(screen.queryByTestId("bot-avatar-input")).toBeNull();

    fireEvent.click(screen.getByTestId("bot-sprite-option-quack"));
    expect(checked()).toEqual(["quack"]);
    expect(
      options.filter((it) => it.tabIndex === 0).map((it) => it.ariaLabel),
    ).toEqual(["quack"]);
    const press = (key: string) =>
      fireEvent.keyDown(
        options.find((it) => it.getAttribute("aria-checked") === "true")!,
        { key },
      );
    press("ArrowRight");
    expect(checked()).toEqual(["kit"]);
    press("ArrowUp");
    expect(checked()).toEqual(["hop"]);
    press("ArrowDown");
    press("ArrowLeft");
    expect(checked()).toEqual(["quack"]);

    fireEvent.click(screen.getByTestId("bot-save"));
    await waitFor(() => expect(fake.updated).toHaveLength(1));
    expect((fake.updated[0] as Record<string, unknown>).sprite).toBe("quack");
  });

  it("asks before deleting, from the list or the page, then goes back to the list", async ({
    expect,
  }) => {
    const fake = await mount();

    const items = await openRowMenu("jarvis");
    fireEvent.click(items.find((it) => it.textContent?.includes("Delete"))!);
    expect(
      await screen.findByText(/Its past answers keep showing/),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Delete bot" }));
    await waitFor(() => expect(fake.deleted).toEqual([JARVIS.id]));

    cleanup();
    await alepha!.stop();
    alepha = undefined;
    pushed = [];
    const page = await openPage(JARVIS.id);
    fireEvent.click(screen.getByTestId("bot-delete"));
    await screen.findByText(/Its past answers keep showing/);
    fireEvent.click(screen.getByRole("button", { name: "Delete bot" }));
    await waitFor(() => expect(page.deleted).toEqual([JARVIS.id]));
    await waitFor(() =>
      expect(pushed).toContainEqual({
        target: "projectSettingsBots",
        options: { params: { projectSlug: "acme" } },
      }),
    );
  });

  it("edits a built-in with its name read-only, and resets a changed one to its defaults, never deleting it (#E240)", async ({
    expect,
  }) => {
    FakeLinkProvider.items = [LORE, JOB, JARVIS];
    const list = await mount();

    const jobRow = tableRowOf("runner");
    expect(within(jobRow).getByTestId("bot-row-overridden")).toBeTruthy();
    expect(
      within(jobRow).getByTestId("bot-avatar").getAttribute("data-builtin"),
    ).toBe("runner");
    const items = await openRowMenu("runner");
    expect(items.map((it) => it.textContent)).toEqual([
      "Edit",
      "Reset to defaults",
    ]);
    fireEvent.keyDown(document.activeElement ?? document.body, {
      key: "Escape",
    });
    expect(list.deleted).toEqual([]);

    cleanup();
    await alepha!.stop();
    alepha = undefined;
    const fake = await openPage("runner");
    expect(screen.getByTestId("bot-builtin-sprite")).toBeTruthy();
    expect(screen.queryByTestId("bot-sprite-field")).toBeNull();
    // A job bot's source is its prompts'.
    expect(screen.queryByTestId("bot-source")).toBeNull();
    const name = within(screen.getByTestId("bot-name")).getByRole(
      "textbox",
    ) as HTMLInputElement;
    expect(name.value).toBe("Runner");
    expect(name.disabled).toBe(true);
    expect(screen.getByTestId("bot-page-overridden")).toBeTruthy();
    expect(screen.queryByTestId("bot-delete")).toBeNull();

    fireEvent.click(screen.getByTestId("bot-reset"));
    await screen.findByText(/go back to the project's defaults/);
    fireEvent.click(screen.getByRole("button", { name: "Reset" }));
    await waitFor(() => expect(fake.reset).toEqual(["runner"]));
    expect(fake.deleted).toEqual([]);
  });

  it("shows a built-in never changed with nothing to reset or delete", async ({
    expect,
  }) => {
    await openPage("lore");
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Lore");
    expect(screen.queryByTestId("bot-reset")).toBeNull();
    expect(screen.queryByTestId("bot-delete")).toBeNull();
    expect(screen.getByTestId("bot-save")).toBeTruthy();
  });

  it("shows the page read-only without bot:manage: no save, no delete", async ({
    expect,
  }) => {
    await openPage(JARVIS.id, ["project:read", "chat:read"]);
    expect(screen.queryByTestId("bot-save")).toBeNull();
    expect(screen.queryByTestId("bot-delete")).toBeNull();
    const name = within(screen.getByTestId("bot-name")).getByRole(
      "textbox",
    ) as HTMLInputElement;
    expect(name.disabled).toBe(true);
    // The playbook is shown, never edited: no edit and view toggle.
    const playbook = await screen.findByTestId("bot-preprompt");
    expect(playbook.querySelector("button")).toBeNull();
  });

  it("says a bot that does not exist is not found, with the way back", async ({
    expect,
  }) => {
    await mount(["*"], { botId: crypto.randomUUID() });
    await screen.findByText("This bot does not exist, or no longer does.");
    fireEvent.click(screen.getByRole("button", { name: "Bots" }));
    expect(pushed).toContainEqual({
      target: "projectSettingsBots",
      options: { params: { projectSlug: "acme" } },
    });
  });

  it("says so with AI off, and explains an empty list with a docs link", async ({
    expect,
  }) => {
    FakeLinkProvider.enabled = false;
    FakeLinkProvider.items = [{ ...JARVIS }];
    await mount();
    expect(screen.getByTestId("bots-ai-off")).toBeTruthy();

    cleanup();
    await alepha!.stop();
    alepha = undefined;
    FakeLinkProvider.items = [LORE];
    FakeLinkProvider.enabled = true;
    await mount();
    const empty = screen.getByTestId("bots-empty");
    expect(empty.querySelector("a")?.getAttribute("href")).toBe(
      "https://alepha.dev/lore/docs/project-bots",
    );

    cleanup();
    await alepha!.stop();
    alepha = undefined;
    FakeLinkProvider.items = [];
    await mount(["*"], { waitRows: false });
    const fullEmpty = await screen.findByTestId("bots-empty");
    expect(fullEmpty.querySelector("a")?.getAttribute("href")).toBe(
      "https://alepha.dev/lore/docs/project-bots",
    );
  });
});
