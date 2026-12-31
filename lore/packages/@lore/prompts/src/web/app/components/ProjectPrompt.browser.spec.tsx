import { DialogProvider } from "@alepha/ui";
import type { PromptResource } from "@lore/core/schemas";
import { projectFixture } from "@lore/core/testing";
import {
  BotConsent,
  currentProjectAtom,
  I18n,
  pageCrumbAtom,
  MemberFeedHub,
} from "@lore/core/web";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { Alepha, AlephaError } from "alepha";
import { AlephaDateTime } from "alepha/datetime";
import { AlephaLogger } from "alepha/logger";
import { AlephaContext, AlephaReact } from "alepha/react";
import { AlephaReactI18n, I18nProvider } from "alepha/react/i18n";
import { AlephaReactRouter } from "alepha/react/router";
import { LinkProvider } from "alepha/server/links";
import { setupJsdomMocks } from "alepha/testing/react";
import { afterEach, beforeAll, describe, it } from "vitest";

import { PromptsI18n } from "../services/PromptsI18n.ts";
import ProjectPrompt from "./ProjectPrompt.tsx";

const RULES = "- Never update the database driver.";

const prompt = (over: Partial<PromptResource> = {}): PromptResource =>
  ({
    name: "nightly",
    builtin: false,
    title: "Nightly check",
    description: "Checks the night's errors.",
    args: [{ name: "quest", type: "quest", accepts: ["todo"] }],
    text: "Work on {{quest.reference}} tonight.",
    source: "read",
    enabled: false,
    permission: "quest:update",
    timeoutSeconds: 600,
    on: "daily@3",
    maxRunsPerHour: 4,
    maxRunsPerDay: 20,
    settleSeconds: 0,
    pins: ["quest"],
    ...over,
  }) as PromptResource;

const world: {
  items: PromptResource[];
  hosts: string[];
  updates: Array<{ name: string; body: unknown }>;
  refuse: boolean;
  /** The project's host agent default (#Q4914). */
  defaultAgent?: string;
  /** What the rules select asked the server for (#Q6672). */
  searches: string[];
  /** What the member holds, everything when absent. */
  permissions?: string[];
} = {
  searches: [],
  items: [],
  hosts: [],
  updates: [],
  refuse: false,
};

class FakeLinks extends LinkProvider {
  override client(): any {
    const answers: Record<string, (input: any) => unknown> = {
      listPrompts: () => ({
        items: world.items,
        pages: [{ key: "quest", label: "Quest view" }],
      }),
      listPromptTitles: () => ({
        items: world.items,
      }),
      listPromptHosts: () => ({ hosts: world.hosts }),
      listPromptChatAgents: () => ({
        items: [{ handle: "ops", name: "Ops Bot" }],
      }),
      listPromptArgOptions: () => ({ items: [] }),
      // One prompt, its rules' text included, which the list leaves out.
      getPrompt: (input: any) => {
        const row = world.items.find((it) => it.name === input.params.name);
        return row?.rules && !row.rules.reason
          ? { ...row, rules: { ...row.rules, text: RULES } }
          : row;
      },
      listPromptRulesFolios: (input: any) => {
        const search = input.query?.search ?? "";
        world.searches.push(search);
        return {
          items: [
            { number: 12, title: "Update rules" },
            { number: 7, title: "House style" },
          ].filter((it) =>
            it.title.toLowerCase().includes(search.toLowerCase()),
          ),
        };
      },
      // The project's defaults (#Q4637, #Q4879).
      listProjectAgentHosts: () => ({
        items: [
          {
            slug: "laptop",
            newRuns: "auto",
            agents: ["antigravity", "claude"],
            tools: [
              {
                name: "antigravity",
                kind: "agent",
                found: true,
                version: "1.5.27",
                signedIn: true,
                quota: [{ label: "5h", usedPercent: 30 }],
                models: [
                  { id: "gemini-4-neon-high", label: "Gemini 4 Neon (High)" },
                ],
              },
            ],
          },
          { slug: "desktop", newRuns: "auto", agents: ["claude"], tools: [] },
        ],
      }),
      listAgentAccounts: () => ({
        items: [
          { name: "team", agent: "claude", isDefault: !world.defaultAgent },
        ],
        ...(world.defaultAgent ? { defaultAgent: world.defaultAgent } : {}),
      }),
      getProjectEventCatalog: () => ({
        items: [
          {
            name: "quest.created",
            label: "Quest created",
            resource: "quest",
            fields: {},
            permission: "quest:read",
            available: true,
          },
        ],
      }),
      updatePrompt: (input: any) => {
        world.updates.push({ name: input.params.name, body: input.body });
        if (world.refuse) throw new AlephaError("Refused");
        return world.items.find((it) => it.name === input.params.name);
      },
      listProjectJobs: () => ({
        items: [
          {
            id: "j1",
            kind: "prompt",
            prompt: "nightly",
            status: "succeeded",
            queuedAt: "2026-11-25T10:00:00.000Z",
          },
          {
            id: "j2",
            kind: "prompt",
            prompt: "triage",
            status: "failed",
            queuedAt: "2026-11-25T11:00:00.000Z",
          },
        ],
      }),
    };
    return new Proxy(
      {},
      {
        get: (_target, name: string) =>
          Object.assign(async (input: unknown) => answers[name]?.(input), {
            can: () => true,
          }),
      },
    );
  }
}

/**
 * A prompt's own page (#Q4326): its properties in the aside, three tabs
 * (Prompt, Jobs, Settings, #Q4355), Copy, Run and Duplicate in the toolbar,
 * and a not-found state for a name the project has no prompt for.
 */
describe("ProjectPrompt", () => {
  beforeAll(() => {
    setupJsdomMocks();
  });

  let alepha: Alepha | undefined;

  afterEach(async () => {
    cleanup();
    await alepha?.stop();
    alepha = undefined;
    world.items = [];
    world.hosts = [];
    world.updates = [];
    world.refuse = false;
    world.defaultAgent = undefined;
    world.searches = [];
    world.permissions = undefined;
    // The tab is kept in the address, which outlives a case under jsdom.
    window.history.replaceState({}, "", "/");
  });

  const show = async (name: string) => {
    alepha = Alepha.create()
      .with(AlephaLogger)
      .with(AlephaDateTime)
      .with({ provide: LinkProvider, use: FakeLinks })
      .with(AlephaReact)
      .with(AlephaReactI18n)
      .with(AlephaReactRouter)
      // The job lists listen to the member feed (#Q4760).
      .with(MemberFeedHub);
    alepha.inject(I18n);
    alepha.inject(PromptsI18n);
    alepha.inject(BotConsent);
    await alepha.start();
    await alepha.inject(I18nProvider).setLang("en");
    alepha.store.set(currentProjectAtom, {
      ...projectFixture(
        world.permissions ? { permissions: world.permissions } : {},
      ),
      slug: "acme",
    } as never);
    render(
      <AlephaContext.Provider value={alepha}>
        <DialogProvider>
          <ProjectPrompt name={name} />
        </DialogProvider>
      </AlephaContext.Provider>,
    );
    await screen.findByTestId("project-prompt");
  };

  it("shows the words, the properties beside them, three tabs, and Copy, Run, Duplicate and Edit only", async ({
    expect,
  }) => {
    // `dependencies` is a page this project does not offer: left out.
    world.items = [prompt({ pins: ["quest", "dependencies"] })];
    world.hosts = ["desktop"];
    await show("nightly");

    expect((await screen.findByTestId("prompt-page-text")).textContent).toBe(
      "Work on {{quest.reference}} tonight.",
    );
    const aside = screen.getByTestId("prompt-aside").parentElement
      ?.parentElement as HTMLElement;
    expect(screen.getByTestId("prompt-page-title").textContent).toContain(
      "Nightly check",
    );
    expect(screen.getByTestId("prompt-page-trigger").textContent).toBe(
      "daily@3 · off",
    );
    expect(aside.textContent).toContain("Quest view");
    expect(aside.textContent).not.toMatch(/dependencies/i);
    for (const label of ["Copy", "Run", "Duplicate", "Edit"]) {
      expect(screen.getByRole("button", { name: label })).toBeTruthy();
    }
    expect(screen.getByTestId("prompt-page-edit")).toBeTruthy();
    for (const label of [
      "Jobs",
      "Pin",
      "Trigger",
      "Enable trigger",
      "Disable trigger",
    ]) {
      expect(screen.queryByRole("button", { name: label })).toBeNull();
    }
    expect(
      screen.getAllByRole("radio").map((it) => it.textContent?.trim()),
    ).toEqual(["Prompt", "Jobs", "Settings"]);
  });

  it("lists this prompt's jobs alone on the Jobs tab, with no prompt filter", async ({
    expect,
  }) => {
    world.items = [prompt()];
    await show("nightly");
    fireEvent.click(await screen.findByRole("radio", { name: "Jobs" }));
    await waitFor(() =>
      expect(
        screen.queryAllByTestId("job-prompt").map((it) => it.textContent),
      ).toEqual(["Nightly check"]),
    );
    expect(screen.queryByTestId("prompt-page-text")).toBeNull();
    fireEvent.keyDown(screen.getByRole("button", { name: "Filter" }), {
      key: "ArrowDown",
    });
    const filters = (await screen.findAllByRole("menuitem"))
      .map((it) => it.textContent)
      .join(" ");
    expect(filters).toContain("Status");
    expect(filters).not.toContain("Prompt");
  });

  it("holds pins, the source select, and the trigger with its switch on the Settings tab (#Q4409, #Q4581)", async ({
    expect,
  }) => {
    world.items = [prompt()];
    await show("nightly");
    fireEvent.click(await screen.findByRole("radio", { name: "Settings" }));
    const settings = await screen.findByTestId("prompt-page-settings");
    expect(
      within(settings).getByRole("combobox", { name: "Pinned on" }).textContent,
    ).toContain("Quest view");
    // The trigger in place (#Q4581): when, read from `daily@3`.
    const trigger = within(settings).getByTestId("prompt-settings-trigger");
    expect(
      within(trigger).getByRole("combobox", { name: "Runs" }).textContent,
    ).toContain("On a schedule");
    expect(
      within(trigger).getByRole("combobox", { name: "Schedule" }).textContent,
    ).toContain("Every day");
    expect(
      within(trigger).getByRole("combobox", { name: "Hour (UTC)" }).textContent,
    ).toContain("03:00 UTC");
    expect(within(trigger).getByText("Runs per hour")).toBeTruthy();
    expect(
      within(settings).getByRole("switch", { name: "Enable trigger" }),
    ).toBeTruthy();
    // Pinned and triggered in place (#Q4580, #Q4581): no Pin nor Trigger
    // button, no dialog.
    expect(
      within(settings).queryByRole("button", { name: "Trigger" }),
    ).toBeNull();
    expect(within(settings).queryByRole("button", { name: "Pin" })).toBeNull();
    expect(
      within(settings).getByRole("combobox", { name: "Source" }).textContent,
    ).toContain("Read-only");
    expect(within(settings).queryByText("Words")).toBeNull();
    expect(within(settings).queryByRole("button", { name: "Edit" })).toBeNull();
  });

  it("names the machine and the account a run takes on the Settings tab: the stored ones, else Auto and the project's default (#Q4637, #Q6755)", async ({
    expect,
  }) => {
    world.items = [
      prompt(),
      prompt({ name: "pinned", host: "desktop", agentAccount: "ci" }),
    ];
    await show("nightly");
    fireEvent.click(await screen.findByRole("radio", { name: "Settings" }));
    await waitFor(() =>
      expect(screen.getByTestId("prompt-settings-host").textContent).toBe(
        "Auto",
      ),
    );
    await waitFor(() =>
      expect(screen.getByTestId("prompt-settings-account").textContent).toBe(
        "Project default (team)",
      ),
    );
    cleanup();
    await alepha?.stop();

    await show("pinned");
    fireEvent.click(await screen.findByRole("radio", { name: "Settings" }));
    expect(
      (await screen.findByTestId("prompt-settings-host")).textContent,
    ).toBe("desktop");
    expect(screen.getByTestId("prompt-settings-account").textContent).toBe(
      "ci",
    );
  });

  it("names the project's host agent default on the Settings tab, with its quota, when it is the default (#Q4914)", async ({
    expect,
  }) => {
    world.items = [prompt()];
    world.defaultAgent = "antigravity";
    await show("nightly");
    fireEvent.click(await screen.findByRole("radio", { name: "Settings" }));
    await waitFor(() =>
      expect(screen.getByTestId("prompt-settings-account").textContent).toBe(
        "Project default (Antigravity (host))",
      ),
    );
    expect(await screen.findByTestId("prompt-settings-quota")).toBeTruthy();
  });

  it("saves the source picked on the Settings tab, with no dialog", async ({
    expect,
  }) => {
    world.items = [prompt({ builtin: true, on: "manual" })];
    await show("nightly");
    fireEvent.click(await screen.findByRole("radio", { name: "Settings" }));
    const settings = await screen.findByTestId("prompt-page-settings");
    const select = within(settings).getByRole("combobox", { name: "Source" });
    fireEvent.click(select);
    if (!screen.queryByRole("option", { name: "Read-write" })) {
      fireEvent.keyDown(select, { key: "ArrowDown" });
    }
    fireEvent.click(await screen.findByRole("option", { name: "Read-write" }));
    await waitFor(() =>
      expect(world.updates).toEqual([
        { name: "nightly", body: { source: "write" } },
      ]),
    );
    expect(screen.queryByTestId("prompt-editor")).toBeNull();
  });

  it("puts the source back when the server refuses it", async ({ expect }) => {
    world.items = [prompt({ builtin: true, on: "manual" })];
    world.refuse = true;
    await show("nightly");
    fireEvent.click(await screen.findByRole("radio", { name: "Settings" }));
    const settings = await screen.findByTestId("prompt-page-settings");
    const select = within(settings).getByRole("combobox", { name: "Source" });
    fireEvent.click(select);
    if (!screen.queryByRole("option", { name: "Read-write" })) {
      fireEvent.keyDown(select, { key: "ArrowDown" });
    }
    fireEvent.click(await screen.findByRole("option", { name: "Read-write" }));
    await waitFor(() => expect(world.updates).toHaveLength(1));
    await waitFor(() =>
      expect(
        within(settings).getByRole("combobox", { name: "Source" }).textContent,
      ).toContain("Read-only"),
    );
  });

  const pick = async (scope: HTMLElement, name: string, label: string) => {
    const select = within(scope).getByRole("combobox", { name });
    fireEvent.click(select);
    if (!screen.queryByRole("option", { name: label })) {
      fireEvent.keyDown(select, { key: "ArrowDown" });
    }
    fireEvent.click(await screen.findByRole("option", { name: label }));
  };

  it("links the rules folio found by a server search, clears it, and goes back when refused (#Q6672)", async ({
    expect,
  }) => {
    world.items = [prompt()];
    await show("nightly");
    fireEvent.click(await screen.findByRole("radio", { name: "Settings" }));
    const settings = await screen.findByTestId("prompt-page-settings");
    const select = await within(settings).findByRole("combobox", {
      name: "Rules",
    });
    expect(select.textContent).toContain("None");
    fireEvent.click(select);
    const box = await screen.findByPlaceholderText("Search…");
    fireEvent.change(box, { target: { value: "house" } });
    await waitFor(() => expect(world.searches).toContain("house"));
    fireEvent.click(
      await screen.findByRole("option", { name: "#F7 House style" }),
    );
    await waitFor(() =>
      expect(world.updates).toEqual([
        { name: "nightly", body: { rules: "#F7" } },
      ]),
    );
    cleanup();
    await alepha?.stop();

    world.updates = [];
    world.refuse = true;
    world.items = [prompt({ rules: { number: 12, title: "Update rules" } })];
    await show("nightly");
    const linked = await screen.findByRole("combobox", { name: "Rules" });
    await waitFor(() =>
      expect(linked.textContent).toContain("#F12 Update rules"),
    );
    fireEvent.click(linked);
    // Pressing the picked one again clears it.
    fireEvent.click(
      await screen.findByRole("option", { name: "#F12 Update rules" }),
    );
    await waitFor(() =>
      expect(world.updates).toEqual([
        { name: "nightly", body: { rules: null } },
      ]),
    );
    await waitFor(() =>
      expect(linked.textContent).toContain("#F12 Update rules"),
    );
  });

  it("disables the rules select without folio:read, showing the folio's number (#Q6672)", async ({
    expect,
  }) => {
    world.items = [prompt({ rules: { number: 12 } })];
    world.permissions = ["project:read", "prompt:manage"];
    await show("nightly");
    fireEvent.click(await screen.findByRole("radio", { name: "Settings" }));
    const select = await screen.findByRole("combobox", { name: "Rules" });
    expect(select.textContent).toContain("#F12");
    expect(select.hasAttribute("disabled")).toBe(true);
    expect(world.searches).toEqual([]);
  });

  it("shows the rules under the words with a link to their folio, or why they cannot be read (#Q6672)", async ({
    expect,
  }) => {
    world.items = [prompt({ rules: { number: 12, title: "Update rules" } })];
    await show("nightly");
    const rules = await screen.findByTestId("prompt-page-rules");
    await waitFor(() => expect(rules.textContent).toContain(RULES));
    const link = within(rules).getByRole("link", {
      name: "#F12 Update rules",
    });
    expect(link.getAttribute("href")).toBe("/acme/folios/12");
    expect(screen.getByTestId("prompt-page-text").textContent).toBe(
      "Work on {{quest.reference}} tonight.",
    );
    cleanup();
    await alepha?.stop();

    const reason = "The prompt's rules folio #F12 is empty";
    world.items = [
      prompt({ rules: { number: 12, title: "Update rules", reason } }),
    ];
    await show("nightly");
    const broken = await screen.findByTestId("prompt-page-rules");
    expect(broken.textContent).toContain(reason);
    expect(broken.textContent).not.toContain(RULES);
    cleanup();
    await alepha?.stop();

    world.items = [prompt()];
    await show("nightly");
    await screen.findByTestId("prompt-page-text");
    expect(screen.queryByTestId("prompt-page-rules")).toBeNull();
  });

  it("sets the trigger with its controls and saves the `on` word they write (#Q4581)", async ({
    expect,
  }) => {
    world.items = [prompt()];
    await show("nightly");
    fireEvent.click(await screen.findByRole("radio", { name: "Settings" }));
    const trigger = await screen.findByTestId("prompt-settings-trigger");
    await pick(trigger, "Schedule", "Every week");
    await pick(
      await within(trigger).findByTestId("prompt-trigger-form"),
      "Day",
      "Friday",
    );
    fireEvent.click(within(trigger).getByTestId("prompt-trigger-save"));
    await waitFor(() => expect(world.updates).toHaveLength(1));
    expect(world.updates[0]?.body).toMatchObject({ on: "weekly@fri@3" });
  });

  it("shows only when a prompt runs by hand only, and adds events once picked (#Q4581)", async ({
    expect,
  }) => {
    world.items = [prompt({ on: "manual" })];
    await show("nightly");
    fireEvent.click(await screen.findByRole("radio", { name: "Settings" }));
    const trigger = await screen.findByTestId("prompt-settings-trigger");
    expect(
      within(trigger).getByRole("combobox", { name: "Runs" }).textContent,
    ).toContain("By hand only");
    for (const label of [
      "Runs per hour",
      "Runs per day",
      "Only when there is something to do in",
    ]) {
      expect(within(trigger).queryByText(label)).toBeNull();
    }
    expect(screen.queryByTestId("prompt-page-switch")).toBeNull();

    await pick(trigger, "Runs", "On events");
    expect(await within(trigger).findByText("Runs per hour")).toBeTruthy();
    // No event picked yet: nothing to save.
    expect(
      within(trigger)
        .getByTestId("prompt-trigger-save")
        .hasAttribute("disabled"),
    ).toBe(true);
    await pick(trigger, "Events", "Quest created");
    fireEvent.click(within(trigger).getByTestId("prompt-trigger-save"));
    await waitFor(() => expect(world.updates).toHaveLength(1));
    expect(world.updates[0]?.body).toMatchObject({
      on: "event:quest.created",
    });
  });

  it("keeps a hand-written trigger the controls cannot express as text, still editable (#Q4581)", async ({
    expect,
  }) => {
    world.items = [prompt({ on: "daily@3,hourly" })];
    await show("nightly");
    fireEvent.click(await screen.findByRole("radio", { name: "Settings" }));
    const trigger = await screen.findByTestId("prompt-settings-trigger");
    expect(
      within(trigger).getByRole("combobox", { name: "Runs" }).textContent,
    ).toContain("As written");
    const raw = within(trigger).getByRole("textbox", { name: "Written as" });
    expect((raw as HTMLInputElement).value).toBe("daily@3,hourly");
    fireEvent.change(raw, { target: { value: "6h" } });
    fireEvent.click(within(trigger).getByTestId("prompt-trigger-save"));
    await waitFor(() => expect(world.updates).toHaveLength(1));
    expect(world.updates[0]?.body).toMatchObject({ on: "6h" });
  });

  it("turns to As written on the word the controls hold, picks kept (#Q4581)", async ({
    expect,
  }) => {
    world.items = [prompt()];
    await show("nightly");
    fireEvent.click(await screen.findByRole("radio", { name: "Settings" }));
    const trigger = await screen.findByTestId("prompt-settings-trigger");
    await pick(trigger, "Schedule", "Every week");
    await pick(trigger, "Runs", "As written");
    const raw = await within(trigger).findByRole("textbox", {
      name: "Written as",
    });
    expect((raw as HTMLInputElement).value).toBe("weekly@mon@3");
    // Written as `manual`, it runs by hand only: nothing else shows.
    fireEvent.change(raw, { target: { value: "manual" } });
    await waitFor(() =>
      expect(within(trigger).queryByText("Runs per hour")).toBeNull(),
    );
  });

  const pickPage = async (label: string) => {
    const settings = await screen.findByTestId("prompt-page-settings");
    const select = within(settings).getByRole("combobox", {
      name: "Pinned on",
    });
    fireEvent.click(select);
    if (!screen.queryByRole("option", { name: label })) {
      fireEvent.keyDown(select, { key: "ArrowDown" });
    }
    fireEvent.click(await screen.findByRole("option", { name: label }));
    return settings;
  };

  it("saves the pins picked on the Settings tab, with no dialog (#Q4580)", async ({
    expect,
  }) => {
    world.items = [prompt({ pins: [] })];
    await show("nightly");
    fireEvent.click(await screen.findByRole("radio", { name: "Settings" }));
    await pickPage("Quest view");
    await waitFor(() =>
      expect(world.updates).toEqual([
        { name: "nightly", body: { pins: ["quest"] } },
      ]),
    );
    expect(screen.queryByTestId("prompt-pins")).toBeNull();
  });

  it("puts the pins back when the server refuses them (#Q4580)", async ({
    expect,
  }) => {
    world.items = [prompt({ pins: [] })];
    world.refuse = true;
    await show("nightly");
    fireEvent.click(await screen.findByRole("radio", { name: "Settings" }));
    const settings = await pickPage("Quest view");
    await waitFor(() => expect(world.updates).toHaveLength(1));
    await waitFor(() =>
      expect(
        within(settings).getByRole("combobox", { name: "Pinned on" })
          .textContent,
      ).toContain("Nowhere"),
    );
  });

  it("offers no Run and no Edit without a ready host and on a built-in, and Source on its Settings tab", async ({
    expect,
  }) => {
    world.items = [prompt({ builtin: true, on: "manual" })];
    await show("nightly");
    await screen.findByTestId("prompt-page-text");
    expect(screen.queryByRole("button", { name: "Run" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Edit" })).toBeNull();
    fireEvent.click(await screen.findByRole("radio", { name: "Settings" }));
    const settings = await screen.findByTestId("prompt-page-settings");
    expect(within(settings).queryByTestId("prompt-page-switch")).toBeNull();
    expect(
      within(settings).getByRole("combobox", { name: "Source" }),
    ).toBeTruthy();
  });

  it("ends the breadcrumb with the prompt's title, or its name without one (#Q4536)", async ({
    expect,
  }) => {
    world.items = [prompt(), prompt({ name: "untitled", title: "" })];
    await show("nightly");
    await waitFor(() =>
      expect(alepha?.store.get(pageCrumbAtom)).toEqual({
        routeName: "projectPrompt",
        label: "Nightly check",
      }),
    );
    cleanup();
    await alepha?.stop();

    await show("untitled");
    await waitFor(() =>
      expect(alepha?.store.get(pageCrumbAtom)).toEqual({
        routeName: "projectPrompt",
        label: "untitled",
      }),
    );
  });

  it("says so for a name the project has no prompt for", async ({ expect }) => {
    world.items = [prompt()];
    await show("missing");
    const page = screen.getByTestId("project-prompt");
    expect(
      await within(page).findByText("No prompt named missing in this project"),
    ).toBeTruthy();
    expect(screen.queryByTestId("prompt-page-text")).toBeNull();
  });

  it("saves host, host-login account (with quota bar) and live model on change on the Settings tab (#Q4879)", async ({
    expect,
  }) => {
    world.items = [prompt({ builtin: true, on: "manual" })];
    await show("nightly");
    fireEvent.click(await screen.findByRole("radio", { name: "Settings" }));
    const settings = await screen.findByTestId("prompt-page-settings");

    // Pick Antigravity (host) from the editable Account select.
    const accountSelect = within(settings).getByTestId(
      "prompt-settings-account",
    );
    fireEvent.click(accountSelect);
    fireEvent.click(
      await screen.findByRole("option", { name: "Antigravity (host)" }),
    );
    await waitFor(() =>
      expect(world.updates).toContainEqual({
        name: "nightly",
        body: { agent: "antigravity" },
      }),
    );

    // Pick desktop from Host select.
    const hostSelect = within(settings).getByTestId("prompt-settings-host");
    fireEvent.click(hostSelect);
    fireEvent.click(await screen.findByRole("option", { name: "desktop" }));
    await waitFor(() =>
      expect(world.updates).toContainEqual({
        name: "nightly",
        body: { host: "desktop" },
      }),
    );

    // When prompt already stores agent: "antigravity", quota bar and live host model appear.
    cleanup();
    await alepha?.stop();
    world.updates = [];
    world.items = [
      prompt({ builtin: true, on: "manual", agent: "antigravity" }),
    ];
    await show("nightly");
    fireEvent.click(await screen.findByRole("radio", { name: "Settings" }));
    const agySettings = await screen.findByTestId("prompt-page-settings");
    expect(
      (await within(agySettings).findByTestId("prompt-settings-quota"))
        .textContent,
    ).toContain("30%");
    const modelSelect = within(agySettings).getByTestId(
      "prompt-settings-model",
    );
    fireEvent.click(modelSelect);
    fireEvent.click(
      await screen.findByRole("option", { name: "Gemini 4 Neon (High)" }),
    );
    await waitFor(() =>
      expect(world.updates).toContainEqual({
        name: "nightly",
        body: { model: "gemini-4-neon-high" },
      }),
    );

    // Switching Account to another agent clears an incompatible saved model.
    cleanup();
    await alepha?.stop();
    world.updates = [];
    world.items = [
      prompt({
        builtin: true,
        on: "manual",
        agentAccount: "team",
        model: "claude-sonnet-4-6",
      }),
    ];
    await show("nightly");
    fireEvent.click(await screen.findByRole("radio", { name: "Settings" }));
    const switchSettings = await screen.findByTestId("prompt-page-settings");
    fireEvent.click(
      within(switchSettings).getByTestId("prompt-settings-account"),
    );
    fireEvent.click(
      await screen.findByRole("option", { name: "Antigravity (host)" }),
    );
    await waitFor(() =>
      expect(world.updates).toContainEqual({
        name: "nightly",
        body: { agent: "antigravity", model: null },
      }),
    );
  });

  it("shows and saves Chat agent on the Settings tab for prompts with a room arg (#Q4900)", async ({
    expect,
  }) => {
    world.items = [
      prompt({
        name: "team-notes",
        title: "Team notes",
        args: [{ name: "room", type: "room" }],
        source: "none",
        on: "manual",
      }),
    ];
    await show("team-notes");
    fireEvent.click(await screen.findByRole("radio", { name: "Settings" }));
    const settings = await screen.findByTestId("prompt-page-settings");
    const select = within(settings).getByTestId("prompt-settings-chat-agent");
    fireEvent.click(select);
    fireEvent.click(
      await screen.findByRole("option", { name: "@ops — Ops Bot" }),
    );
    await waitFor(() =>
      expect(world.updates).toContainEqual({
        name: "team-notes",
        body: { chatAgent: "ops" },
      }),
    );

    const chatSkillSwitch = within(settings).getByTestId(
      "prompt-settings-chat-skill",
    );
    fireEvent.click(chatSkillSwitch);
    await waitFor(() =>
      expect(world.updates).toContainEqual({
        name: "team-notes",
        body: { chatSkill: false },
      }),
    );
  });
});
