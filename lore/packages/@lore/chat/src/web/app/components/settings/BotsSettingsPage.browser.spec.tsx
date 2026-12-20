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
import { AlephaReactRouter } from "alepha/react/router";
import { ValidationError } from "alepha/server";
import { LinkProvider } from "alepha/server/links";
import { setupJsdomMocks } from "alepha/testing/react";
import { afterEach, beforeAll, describe, it } from "vitest";

import type { BotResource } from "../../../../api/schemas/botResourceSchema.ts";
import { ChatI18n } from "../../services/ChatI18n.ts";
import BotsSettingsPage from "./BotsSettingsPage.tsx";

// The lazy editor chunk, loaded before any spec waits on the dialog.
preloadMarkdownEditor();

const CREATOR_ID = crypto.randomUUID();

const JARVIS: BotResource = {
  id: crypto.randomUUID(),
  handle: "jarvis",
  name: "Jarvis",
  builtin: false,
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
  icon: "lore",
  overridden: false,
  source: "none",
};
const JOB: BotResource = {
  id: "job",
  handle: "job",
  name: "Job",
  builtin: true,
  mode: "job",
  icon: "square-terminal",
  tone: "muted",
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
  public uploaded: Array<{ bucket?: string; name: string }> = [];
  public uploadIds: string[] = [];

  // matches the real client's own loose virtual-action shape
  override client(): any {
    return virtualClientFake({
      uploadFile: async (config: {
        body: { file: File };
        query?: { bucket?: string };
      }) => {
        this.uploaded.push({
          bucket: config.query?.bucket,
          name: config.body.file.name,
        });
        const id = this.uploadIds.shift() ?? crypto.randomUUID();
        return {
          id,
          name: config.body.file.name,
          mimeType: config.body.file.type,
          size: config.body.file.size,
        };
      },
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
      getBot: async (config: { params: { botId: string } }) =>
        FakeLinkProvider.items.find((it) => it.id === config.params.botId) ??
        JARVIS,
      updateBot: async (config: { body: Record<string, unknown> }) => {
        this.updated.push(config.body);
        return { ...JARVIS, ...config.body };
      },
      createBot: async (config: { body: { handle: string } }) => {
        if (config.body.handle === "lore") {
          const message = "@lore is the built-in agent";
          throw new ValidationError(
            { part: "body", issues: [{ path: "/handle", message }] },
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

describe("Settings > Members > Bots (#Q5502)", () => {
  let alepha: Alepha | undefined;

  beforeAll(() => {
    setupJsdomMocks();
  });

  afterEach(async () => {
    cleanup();
    await alepha?.stop();
    alepha = undefined;
    FakeLinkProvider.enabled = true;
    FakeLinkProvider.items = [LORE, JARVIS];
  });

  const mount = async (permissions: string[] = ["*"], waitRows = true) => {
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
      projectFixture({ capabilities: ["chat"], permissions }),
    );
    render(
      <AlephaContext.Provider value={alepha}>
        <TooltipProvider>
          <DialogProvider>
            <BotsSettingsPage />
          </DialogProvider>
        </TooltipProvider>
      </AlephaContext.Provider>,
    );
    if (waitRows) {
      await screen.findAllByTestId("bot-row");
    }
    return alepha.inject(FakeLinkProvider);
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
    expect(loreRow.textContent).toContain("@lore");
    expect(loreRow.textContent).toContain("None");
    // A built-in is edited, never deleted (#E240); one never changed has
    // nothing to reset.
    const loreItems = await openRowMenu("lore");
    expect(loreItems.map((it) => it.textContent)).toEqual(["Edit"]);
    fireEvent.keyDown(document.activeElement ?? document.body, {
      key: "Escape",
    });

    const jarvisRow = tableRowOf("jarvis");
    expect(jarvisRow.textContent).toContain("@jarvis");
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
      LORE,
      { ...JARVIS, memoryFolioId: crypto.randomUUID(), memoryFolioShortId: 12 },
    ];
    await mount();

    const links = screen.getAllByTestId("bot-memory");
    // `@lore` has none: only the project's own agents remember.
    expect(links).toHaveLength(1);
    expect(links[0]!.textContent).toBe("Memory");
    expect(links[0]!.getAttribute("href")).toMatch(/\/folios\/12$/);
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

  it("shows a refused handle under its field", async ({ expect }) => {
    const fake = await mount();

    fireEvent.click(screen.getByRole("button", { name: "New bot" }));
    const handle = (await screen.findByTestId("bot-handle")).querySelector(
      "input",
    )!;
    fireEvent.change(handle, { target: { value: "lore" } });
    fireEvent.change(screen.getByTestId("bot-name").querySelector("input")!, {
      target: { value: "Lore two" },
    });
    fireEvent.click(screen.getByTestId("bot-save"));

    await waitFor(() =>
      expect(screen.getByTestId("bot-handle").textContent).toContain(
        "@lore is the built-in agent",
      ),
    );
    expect(fake.created).toEqual([]);
  });

  it("shows the tools an agent declares on its row, and saves them with the form (#Q4430)", async ({
    expect,
  }) => {
    FakeLinkProvider.items = [
      LORE,
      { ...JARVIS, tools: ["quest_list", "quest_get"] },
    ];
    const fake = await mount();

    expect(tableRowOf("jarvis").textContent).toContain("2 tools");
    const items = await openRowMenu("jarvis");
    fireEvent.click(items.find((it) => it.textContent?.includes("Edit"))!);
    const field = await screen.findByTestId("bot-tools");
    expect(field.textContent).toContain("Tools");
    expect(field.textContent).toContain("2 tools");
    fireEvent.click(screen.getByTestId("bot-save"));

    await waitFor(() => expect(fake.updated).toHaveLength(1));
    expect(fake.updated[0]).toMatchObject({
      tools: ["quest_list", "quest_get"],
    });
  });

  it("shows host, account, model, source controls and the ai:chat read notice in the dialog (#Q4891)", async ({
    expect,
  }) => {
    await mount();
    fireEvent.click(screen.getByRole("button", { name: "New bot" }));
    const hostField = await screen.findByTestId("bot-host");
    const accountField = await screen.findByTestId("bot-account");
    const modelField = await screen.findByTestId("bot-model");
    const sourceField = await screen.findByTestId("bot-source");
    expect(hostField.textContent).toContain("Agent host");
    expect(accountField.textContent).toContain("Agent account");
    expect(modelField.textContent).toContain("Model");
    expect(sourceField.textContent).toContain("Source");
    expect(sourceField.textContent).toContain("ai:chat");
  });

  it("clears host, agentAccount, and model to null when editing a bot (#Q5516)", async ({
    expect,
  }) => {
    FakeLinkProvider.items = [
      LORE,
      {
        ...JARVIS,
        hostSlug: "agent-1",
        agentAccountName: "claude-main",
        model: "claude-haiku-5-5",
      },
    ];
    const fake = await mount();

    const editButton = screen.queryByTestId("bot-edit");
    if (editButton) {
      fireEvent.click(editButton);
    } else {
      const row = screen
        .getAllByTestId("bot-row")
        .find((it) => it.getAttribute("data-handle") === "jarvis")!
        .closest("tr")!;
      fireEvent.click(
        row.querySelector('button[aria-label="Open row actions"]')!,
      );
      const items = await waitFor(() => {
        const found = [...document.querySelectorAll('[role="menuitem"]')];
        expect(found.length).toBeGreaterThan(0);
        return found;
      });
      fireEvent.click(items.find((it) => it.textContent?.includes("Edit"))!);
    }
    const hostField = await screen.findByTestId("bot-host");
    const accountField = screen.getByTestId("bot-account");
    const modelField = screen.getByTestId("bot-model");

    fireEvent.click(hostField.querySelector('[data-slot="control-clear"]')!);
    fireEvent.click(accountField.querySelector('[data-slot="control-clear"]')!);
    fireEvent.click(modelField.querySelector('[data-slot="control-clear"]')!);

    fireEvent.click(screen.getByTestId("bot-save"));

    await waitFor(() => expect(fake.updated).toHaveLength(1));
    const body = fake.updated[0] as Record<string, unknown>;
    expect(body.host).toBeNull();
    expect(body.agentAccount).toBeNull();
    expect(body.model).toBeNull();
    expect(JSON.parse(JSON.stringify(body))).toMatchObject({
      host: null,
      agentAccount: null,
      model: null,
    });
  });

  it("uploads, previews, replaces, and removes a square avatar in BotDialog (#Q5503)", async ({
    expect,
  }) => {
    const existingAvatarId = crypto.randomUUID();
    const uploadedAvatarId = crypto.randomUUID();
    const droppedAvatarId = crypto.randomUUID();
    FakeLinkProvider.items = [
      LORE,
      {
        ...JARVIS,
        avatarId: existingAvatarId,
      },
    ];
    const fake = await mount();
    fake.uploadIds = [uploadedAvatarId, droppedAvatarId];

    const editButton = screen.queryByTestId("bot-edit");
    if (editButton) {
      fireEvent.click(editButton);
    } else {
      const row = screen
        .getAllByTestId("bot-row")
        .find((it) => it.getAttribute("data-handle") === "jarvis")!
        .closest("tr")!;
      fireEvent.click(
        row.querySelector('button[aria-label="Open row actions"]')!,
      );
      const items = await waitFor(() => {
        const found = [...document.querySelectorAll('[role="menuitem"]')];
        expect(found.length).toBeGreaterThan(0);
        return found;
      });
      fireEvent.click(items.find((it) => it.textContent?.includes("Edit"))!);
    }

    // Existing avatar renders full-bleed inside the square box.
    const box = await screen.findByTestId("bot-avatar-box");
    expect(box.className).toContain("aspect-square");
    const initialImg = screen.getByTestId(
      "bot-avatar-preview",
    ) as HTMLImageElement;
    expect(initialImg.getAttribute("src")).toBe(
      `/api/files/${existingAvatarId}`,
    );

    // Upload a replacement image via file input.
    const input = screen.getByTestId("bot-avatar-input") as HTMLInputElement;
    const png = new File(["png-bytes"], "bot.png", { type: "image/png" });
    fireEvent.change(input, { target: { files: [png] } });

    await waitFor(() => expect(fake.uploaded).toHaveLength(1));
    expect(fake.uploaded[0]).toEqual({
      bucket: "chat-agent-avatars",
      name: "bot.png",
    });

    // Drop another image to replace via drag-and-drop.
    const dropped = new File(["jpg-bytes"], "bot2.jpg", {
      type: "image/jpeg",
    });
    fireEvent.drop(box, { dataTransfer: { files: [dropped] } });
    await waitFor(() => expect(fake.uploaded).toHaveLength(2));
    expect(fake.uploaded[1]).toEqual({
      bucket: "chat-agent-avatars",
      name: "bot2.jpg",
    });

    // Remove the avatar and save -> submits `avatar: null`.
    fireEvent.click(screen.getByTestId("bot-avatar-remove"));
    expect(screen.queryByTestId("bot-avatar-preview")).toBeNull();

    fireEvent.click(screen.getByTestId("bot-save"));
    await waitFor(() => expect(fake.updated).toHaveLength(1));
    expect((fake.updated[0] as Record<string, unknown>).avatar).toBeNull();
  });

  it("asks before deleting, saying past answers stay and the handle is freed", async ({
    expect,
  }) => {
    const fake = await mount();

    const items = await openRowMenu("jarvis");
    fireEvent.click(items.find((it) => it.textContent?.includes("Delete"))!);
    const confirm = await screen.findByText(/Its past answers keep showing/);
    expect(confirm).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Delete bot" }));

    await waitFor(() => expect(fake.deleted).toEqual([JARVIS.id]));
  });

  it("edits a built-in with its handle read-only, and resets a changed one to its defaults (#E240)", async ({
    expect,
  }) => {
    FakeLinkProvider.items = [LORE, JOB, JARVIS];
    const fake = await mount();

    const jobRow = tableRowOf("job");
    expect(within(jobRow).getByTestId("bot-row-overridden")).toBeTruthy();
    expect(
      within(jobRow).getByTestId("bot-avatar").getAttribute("data-builtin"),
    ).toBe("job");

    const items = await openRowMenu("job");
    expect(items.map((it) => it.textContent)).toEqual([
      "Edit",
      "Reset to defaults",
    ]);
    fireEvent.click(items.find((it) => it.textContent === "Edit")!);
    const dialog = await screen.findByTestId("bot-dialog");
    await waitFor(() =>
      expect(within(dialog).getByTestId("bot-builtin-icon")).toBeTruthy(),
    );
    expect(within(dialog).queryByTestId("bot-avatar-field")).toBeNull();
    // A job bot's source is its prompts'.
    expect(within(dialog).queryByTestId("bot-source")).toBeNull();
    const handle = within(within(dialog).getByTestId("bot-handle")).getByRole(
      "textbox",
    ) as HTMLInputElement;
    expect(handle.value).toBe("job");
    expect(handle.disabled).toBe(true);
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));

    const again = await openRowMenu("job");
    fireEvent.click(
      again.find((it) => it.textContent === "Reset to defaults")!,
    );
    await screen.findByText(/go back to the project's defaults/);
    fireEvent.click(screen.getByRole("button", { name: "Reset" }));
    await waitFor(() => expect(fake.reset).toEqual(["job"]));
    expect(fake.deleted).toEqual([]);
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
    await mount(["*"], false);
    const fullEmpty = await screen.findByTestId("bots-empty");
    expect(fullEmpty.querySelector("a")?.getAttribute("href")).toBe(
      "https://alepha.dev/lore/docs/project-bots",
    );
  });
});
