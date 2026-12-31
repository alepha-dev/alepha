import { DialogProvider } from "@alepha/ui";
import { projectFixture, virtualClientFake } from "@lore/core/testing";
import { currentProjectAtom, I18n } from "@lore/core/web";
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
import { $page, AlephaReactRouter } from "alepha/react/router";
import { currentUserAtom } from "alepha/security";
import { LinkProvider } from "alepha/server/links";
import { setupJsdomMocks } from "alepha/testing/react";
import { afterEach, beforeAll, describe, it } from "vitest";

import { PromptsI18n } from "../../services/PromptsI18n.ts";
import PromptRunDialog from "./PromptRunDialog.tsx";

const ME = "00000000-0000-4000-8000-00000000000a";
const OTHER = "00000000-0000-4000-8000-00000000000b";

const account = (name: string, over: Record<string, unknown> = {}) => ({
  id: `00000000-0000-4000-8000-${name.padStart(12, "0").slice(-12)}`,
  name,
  agent: "claude",
  kind: "subscription",
  hint: "abcd",
  createdAt: "2026-11-01T10:00:00.000Z",
  home: { id: 1, title: "Acme" },
  isHome: true,
  isDefault: false,
  ...over,
});

const ONE_ACCOUNT = [account("team", { isDefault: true })];

const world = {
  members: [] as { value: string; label: string }[],
  agents: [] as { host: string; agent: string }[],
  /**
   * The project's agent accounts (#Q4637); `undefined` answers 403, as to
   * a rank without `account:read`.
   */
  accounts: ONE_ACCOUNT as ReturnType<typeof account>[] | undefined,
  /** The project's host agent default (#Q4914). */
  defaultAgent: undefined as string | undefined,
  agentHosts: [] as Array<{
    slug: string;
    newRuns?: "auto" | "spare" | "named";
    agents?: string[];
    tools?: unknown[];
  }>,
  /**
   * What Auto would do, and each machine's slots or refusal (#Q6755).
   */
  placement: undefined as
    | {
        items: Array<{
          host: string;
          newRuns?: string;
          slots?: { free: number; total: number };
          online?: boolean;
          refusal?: string;
        }>;
        auto: { machine?: string; waits?: boolean };
      }
    | undefined,
};

class FakeLinkProvider extends LinkProvider {
  // matches the real client's own loose virtual-action shape
  override client(): any {
    return virtualClientFake({
      listPromptArgOptions: async () => ({ items: world.members }),
      listAgentAccounts: async () => {
        if (!world.accounts) throw new Error("Forbidden");
        return {
          items: world.accounts,
          ...(world.defaultAgent ? { defaultAgent: world.defaultAgent } : {}),
        };
      },
      listProjectAgentHosts: async () => ({
        items: world.agentHosts.map((host) => ({
          id: "00000000-0000-4000-8000-000000000099",
          agents: ["claude"],
          tools: [],
          newRuns: "auto",
          ...host,
        })),
      }),
      listPromptHosts: async () =>
        world.placement
          ? {
              hosts: world.placement.items.map((it) => it.host),
              agents: [],
              ...world.placement,
            }
          : { hosts: [], items: [], auto: {}, agents: [] },
    });
  }
}

class Routes {
  projectSettingsAccounts = $page({
    name: "projectSettingsAccounts",
    path: "/:projectSlug/settings/accounts",
    component: () => null,
  });
}

/**
 * The Run and Copy dialog (#Q4280): a member arg starts on the signed-in
 * member (#Q4294), which is what the server takes for one left out.
 */
describe("PromptRunDialog", () => {
  beforeAll(() => {
    setupJsdomMocks();
  });

  let alepha: Alepha | undefined;
  const submitted: {
    args: Record<string, string>;
    host?: string;
    agentAccount?: string;
    agent?: string;
    model?: string;
  }[] = [];

  afterEach(async () => {
    submitted.length = 0;
    world.members = [];
    world.agents = [];
    world.accounts = ONE_ACCOUNT;
    world.defaultAgent = undefined;
    world.agentHosts = [];
    world.placement = undefined;
    cleanup();
    await alepha?.stop();
    alepha = undefined;
  });

  const show = async (
    mode: "copy" | "run",
    busy = false,
    options: { hosts?: string[]; stored?: Record<string, string> } = {},
  ) => {
    world.placement ??= {
      items: (options.hosts ?? ["desktop"]).map((host) => ({ host })),
      auto: {},
    };
    alepha = Alepha.create()
      .with(AlephaLogger)
      .with(AlephaDateTime)
      .with({ provide: LinkProvider, use: FakeLinkProvider })
      .with(AlephaReact)
      .with(AlephaReactI18n)
      .with(AlephaReactRouter);
    alepha.inject(Routes);
    alepha.inject(I18n);
    alepha.inject(PromptsI18n);
    await alepha.start();
    await alepha.inject(I18nProvider).setLang("en");
    alepha.store.set(currentUserAtom, { id: ME, roles: ["user"] } as never);
    alepha.store.set(
      currentProjectAtom,
      projectFixture({ id: 1, title: "Acme", slug: "acme" }),
    );
    render(
      <AlephaContext.Provider value={alepha}>
        <DialogProvider>
          <PromptRunDialog
            open
            onOpenChange={() => {}}
            projectId={1}
            prompt={
              {
                name: "weekly-status",
                title: "Weekly status",
                args: [{ name: "member", type: "member" }],
                ...options.stored,
              } as never
            }
            mode={mode}
            hosts={options.hosts ?? ["desktop"]}
            agents={world.agents}
            busy={busy}
            onSubmit={(body) => submitted.push(body)}
          />
        </DialogProvider>
      </AlephaContext.Provider>,
    );
    await screen.findByTestId("prompt-run-dialog");
  };

  const memberTrigger = () =>
    screen
      .getAllByRole("combobox")
      .find((el) => el.tagName === "BUTTON") as HTMLElement;

  for (const mode of ["copy", "run"] as const) {
    it(`starts a member arg on the signed-in member, in ${mode}`, async ({
      expect,
    }) => {
      world.members = [
        { value: OTHER, label: "Grace" },
        { value: ME, label: "Ada" },
      ];
      await show(mode);

      await waitFor(() => expect(memberTrigger().textContent).toContain("Ada"));
      fireEvent.click(screen.getByTestId("prompt-run-submit"));
      await waitFor(() => expect(submitted).toHaveLength(1));
      expect(submitted[0].args).toEqual({ member: ME });
    });
  }

  it("leaves the select empty for someone who is not a member", async ({
    expect,
  }) => {
    world.members = [{ value: OTHER, label: "Grace" }];
    await show("copy");

    // The options are in once the select is no longer disabled.
    await waitFor(() =>
      expect(memberTrigger().hasAttribute("disabled")).toBe(false),
    );
    expect(memberTrigger().textContent).not.toContain("Grace");
    fireEvent.click(screen.getByTestId("prompt-run-submit"));
    await waitFor(() => expect(submitted).toHaveLength(1));
    expect(submitted[0].args).toEqual({});
  });
  it("offers the models of the chosen host's agent, and the run carries only the model picked (#Q4504, #Q4636)", async ({
    expect,
  }) => {
    world.agents = [{ host: "desktop", agent: "claude" }];
    await show("run");

    const model = await screen.findByRole("combobox", { name: /Model/ });
    fireEvent.click(model);
    for (const family of [
      "claude-haiku",
      "claude-sonnet",
      "claude-opus",
      "claude-fable",
    ]) {
      expect(await screen.findByRole("option", { name: family })).toBeTruthy();
    }
    fireEvent.click(screen.getByRole("option", { name: "claude-opus" }));
    fireEvent.click(screen.getByTestId("prompt-run-submit"));
    await waitFor(() => expect(submitted).toHaveLength(1));
    // On Auto the run sends `*`: the queue picks a machine (#Q6755).
    expect(submitted[0]).toMatchObject({ model: "claude-opus-5-5" });
    expect(submitted[0].host).toBe("*");
    // The account decides the agent: the dialog never sends one.
    expect(submitted[0]).not.toHaveProperty("agent");
  });

  it("offers no model when the chosen host runs no agent with models, nor in copy, and a run then keeps the default (#Q4504)", async ({
    expect,
  }) => {
    // Another host's agent, and an agent CLI with no model list.
    world.agents = [
      { host: "laptop", agent: "claude" },
      { host: "desktop", agent: "gemini-cli" },
    ];
    await show("run", false, { hosts: ["laptop", "desktop"] });
    // Auto may take the laptop's Claude; the desktop runs no agent with models.
    expect(await screen.findByRole("combobox", { name: /Model/ })).toBeTruthy();
    const machine = screen.getByRole("combobox", { name: /Machine/ });
    fireEvent.click(machine);
    fireEvent.click(await screen.findByRole("option", { name: "desktop" }));
    await waitFor(() =>
      expect(screen.queryByRole("combobox", { name: /Model/ })).toBeNull(),
    );
    expect(screen.queryByRole("combobox", { name: /Model/ })).toBeNull();
    fireEvent.click(screen.getByTestId("prompt-run-submit"));
    await waitFor(() => expect(submitted).toHaveLength(1));
    expect(submitted[0].model).toBeUndefined();
    expect(submitted[0]).not.toHaveProperty("agent");
    cleanup();
    await alepha?.stop();

    world.agents = [{ host: "desktop", agent: "claude" }];
    await show("copy");
    expect(screen.queryByRole("combobox", { name: /Model/ })).toBeNull();
  });

  it("spins its submit button while the run is in flight, and only then (#Q4505)", async ({
    expect,
  }) => {
    await show("run");
    const submit = screen.getByTestId("prompt-run-submit");
    expect(submit.getAttribute("aria-busy")).toBeNull();
    cleanup();
    await alepha?.stop();

    await show("run", true);
    const busy = screen.getByTestId("prompt-run-submit");
    expect(busy.getAttribute("aria-busy")).toBe("true");
    expect(busy.hasAttribute("disabled")).toBe(true);
  });

  it("opens on Auto and the project's default agent account, and the run sends the account by name and no machine (#Q4637, #Q6755)", async ({
    expect,
  }) => {
    world.accounts = [
      account("first"),
      account("team", { isDefault: true }),
      account("old", { revokedAt: "2026-11-20T10:00:00.000Z" }),
    ];
    world.agentHosts = [{ slug: "desktop" }, { slug: "laptop" }];
    await show("run", false, { hosts: ["desktop", "laptop"] });

    const picker = await screen.findByRole("combobox", {
      name: /Agent account/,
    });
    await waitFor(() => expect(picker.textContent).toContain("team"));
    await waitFor(() =>
      expect(
        screen.getByRole("combobox", { name: /Machine/ }).textContent,
      ).toContain("Auto"),
    );
    // A revoked account is no choice.
    fireEvent.click(picker);
    expect(await screen.findByRole("option", { name: "first" })).toBeTruthy();
    expect(screen.queryByRole("option", { name: "old" })).toBeNull();
    fireEvent.keyDown(document.activeElement ?? document.body, {
      key: "Escape",
    });

    fireEvent.click(screen.getByTestId("prompt-run-submit"));
    await waitFor(() => expect(submitted).toHaveLength(1));
    expect(submitted[0]).toMatchObject({ agentAccount: "team" });
    expect(submitted[0].host).toBe("*");
  });

  it("opens on the project's host agent default over its accounts, with its quota, and runs it with no account (#Q4914)", async ({
    expect,
  }) => {
    world.accounts = [account("team")];
    world.defaultAgent = "antigravity";
    world.agentHosts = [
      {
        slug: "mac-local",
        agents: ["antigravity", "claude"],
        tools: [
          {
            name: "antigravity",
            kind: "agent",
            found: true,
            signedIn: true,
            quota: [{ label: "5h", usedPercent: 40 }],
          },
        ],
      },
    ];
    await show("run", false, { hosts: ["mac-local"] });
    const picker = await screen.findByRole("combobox", {
      name: /Agent account/,
    });
    await waitFor(() =>
      expect(picker.textContent).toContain("Antigravity (host)"),
    );
    expect(await screen.findByTestId("prompt-run-quota")).toBeTruthy();
    fireEvent.click(screen.getByTestId("prompt-run-submit"));
    await waitFor(() => expect(submitted).toHaveLength(1));
    expect(submitted[0]).toMatchObject({ agent: "antigravity" });
    expect(submitted[0].host).toBe("*");
    expect(submitted[0]).not.toHaveProperty("agentAccount");
  });

  it("opens on the host and the account the prompt stores, over the defaults (#Q4637)", async ({
    expect,
  }) => {
    world.accounts = [account("first"), account("team", { isDefault: true })];
    world.agentHosts = [{ slug: "desktop" }, { slug: "laptop" }];
    await show("run", false, {
      hosts: ["desktop", "laptop"],
      stored: { host: "desktop", agentAccount: "first" },
    });

    await waitFor(() =>
      expect(
        screen.getByRole("combobox", { name: /Agent account/ }).textContent,
      ).toContain("first"),
    );
    fireEvent.click(screen.getByTestId("prompt-run-submit"));
    await waitFor(() => expect(submitted).toHaveLength(1));
    expect(submitted[0]).toMatchObject({
      host: "desktop",
      agentAccount: "first",
    });
  });

  it("says the project has no agent account, links to Settings and offers no Run (#Q4637)", async ({
    expect,
  }) => {
    world.accounts = [
      account("old", { revokedAt: "2026-11-20T10:00:00.000Z" }),
    ];
    await show("run");

    const notice = await screen.findByTestId("prompt-run-no-account");
    expect(notice.textContent).toContain("This project has no agent account.");
    expect(
      within(notice)
        .getByRole("link", { name: "Add one in Settings" })
        .getAttribute("href"),
    ).toBe("/acme/settings/accounts");
    expect(
      screen.queryByRole("combobox", { name: /Agent account/ }),
    ).toBeNull();
    const submit = screen.getByTestId("prompt-run-submit");
    expect(submit.hasAttribute("disabled")).toBe(true);
    fireEvent.click(submit);
    expect(submitted).toHaveLength(0);
  });

  it("offers no account and says nothing of one when the reader may not read them, and the server takes the default (#Q4637)", async ({
    expect,
  }) => {
    world.accounts = undefined;
    await show("run");

    // The machine is in: the dialog has settled.
    await waitFor(() =>
      expect(
        screen.getByRole("combobox", { name: /Machine/ }).textContent,
      ).toContain("Auto"),
    );
    expect(screen.queryByTestId("prompt-run-no-account")).toBeNull();
    expect(
      screen.queryByRole("combobox", { name: /Agent account/ }),
    ).toBeNull();
    fireEvent.click(screen.getByTestId("prompt-run-submit"));
    await waitFor(() => expect(submitted).toHaveLength(1));
    expect(submitted[0]).not.toHaveProperty("agentAccount");
  });

  it("merges signed-in host agents with compact quota and live host models, resets on host switch, and allows zero-account projects (#Q4879)", async ({
    expect,
  }) => {
    world.accounts = [account("team", { isDefault: true })];
    world.agentHosts = [
      {
        slug: "mac-local",
        agents: ["antigravity", "claude"],
        tools: [
          {
            name: "antigravity",
            kind: "agent",
            found: true,
            version: "1.5.27",
            signedIn: true,
            quota: [{ label: "5h", usedPercent: 40 }],
            models: [
              { id: "gemini-4-neon-high", label: "Gemini 4 Neon (High)" },
              {
                id: "gemini-pro-orchestrator-neon",
                label: "Orchestrator (Neon)",
              },
            ],
          },
          {
            name: "claude",
            kind: "agent",
            found: true,
            version: "2.1.332",
            signedIn: true,
            account: "dev@example.com",
          },
        ],
      },
      {
        slug: "linux-box",
        agents: ["claude"],
        tools: [
          {
            name: "claude",
            kind: "agent",
            found: true,
            version: "2.1.7",
            signedIn: false,
          },
        ],
      },
    ];
    await show("run", false, { hosts: ["mac-local", "linux-box"] });
    const machine = screen.getByRole("combobox", { name: /Machine/ });
    fireEvent.click(machine);
    fireEvent.click(await screen.findByRole("option", { name: "mac-local" }));

    // Pick Antigravity (host) alongside project accounts.
    const accountPicker = await screen.findByRole("combobox", {
      name: /Agent account/,
    });
    fireEvent.click(accountPicker);
    expect(
      await screen.findByRole("option", { name: "Claude (host)" }),
    ).toBeTruthy();
    fireEvent.click(
      await screen.findByRole("option", { name: "Antigravity (host)" }),
    );

    // Compact quota bar renders for Antigravity (host).
    expect(await screen.findByTestId("prompt-run-quota")).toBeTruthy();
    expect(screen.getByTestId("prompt-run-quota").textContent).toContain("40%");

    // Live host models appear in the Model select.
    const modelPicker = await screen.findByRole("combobox", { name: /Model/ });
    fireEvent.click(modelPicker);
    fireEvent.click(
      await screen.findByRole("option", { name: "Gemini 4 Neon (High)" }),
    );

    fireEvent.click(screen.getByTestId("prompt-run-submit"));
    await waitFor(() => expect(submitted).toHaveLength(1));
    expect(submitted[0]).toMatchObject({
      host: "mac-local",
      agent: "antigravity",
      model: "gemini-4-neon-high",
    });
    expect(submitted[0]).not.toHaveProperty("agentAccount");

    // Switching to linux-box (no antigravity) resets account and clears stale model.
    const hostPicker = screen.getByRole("combobox", { name: /Machine/ });
    fireEvent.click(hostPicker);
    fireEvent.click(await screen.findByRole("option", { name: "linux-box" }));
    await waitFor(() =>
      expect(accountPicker.textContent).not.toContain("Antigravity"),
    );
    expect(screen.queryByTestId("prompt-run-quota")).toBeNull();
    cleanup();
    await alepha?.stop();

    // Zero-account project can still Run when the host has a signed-in host agent,
    // and switching away to a host with no host agents and back restores it.
    world.accounts = [];
    submitted.length = 0;
    await show("run", false, { hosts: ["mac-local", "linux-box"] });
    await waitFor(() =>
      expect(
        screen.getByRole("combobox", { name: /Agent account/ }).textContent,
      ).toContain("Antigravity (host)"),
    );
    expect(screen.queryByTestId("prompt-run-no-account")).toBeNull();

    const zeroHostPicker = screen.getByRole("combobox", { name: /Machine/ });
    fireEvent.click(zeroHostPicker);
    fireEvent.click(await screen.findByRole("option", { name: "linux-box" }));
    expect(await screen.findByTestId("prompt-run-no-account")).toBeTruthy();

    fireEvent.click(zeroHostPicker);
    fireEvent.click(await screen.findByRole("option", { name: "mac-local" }));
    await waitFor(() =>
      expect(
        screen.getByRole("combobox", { name: /Agent account/ }).textContent,
      ).toContain("Antigravity (host)"),
    );
    const submit = screen.getByTestId("prompt-run-submit");
    expect(submit.hasAttribute("disabled")).toBe(false);
    fireEvent.click(submit);
    await waitFor(() => expect(submitted).toHaveLength(1));
    expect(submitted[0]).toMatchObject({
      host: "mac-local",
      agent: "antigravity",
    });
    expect(submitted[0]).not.toHaveProperty("agentAccount");
    cleanup();
    await alepha?.stop();

    // When the reader cannot list project accounts (accounts === undefined),
    // do not silently pre-select a signed-in host agent on submit.
    world.accounts = undefined;
    submitted.length = 0;
    await show("run", false, { hosts: ["mac-local"] });
    await waitFor(() =>
      expect(
        screen.getByRole("combobox", { name: /Machine/ }).textContent,
      ).toContain("Auto"),
    );
    fireEvent.click(screen.getByTestId("prompt-run-submit"));
    await waitFor(() => expect(submitted).toHaveLength(1));
    expect(submitted[0]).not.toHaveProperty("agent");
    expect(submitted[0]).not.toHaveProperty("agentAccount");
  });

  it("opens on Auto with the machine it would take, lists each machine with its free slots, and greys out one that refuses the run (#Q6755)", async ({
    expect,
  }) => {
    world.placement = {
      items: [
        { host: "desktop", slots: { free: 1, total: 2 }, online: true },
        { host: "laptop", online: false },
        { host: "vps-1", refusal: "Claude is not signed in" },
      ],
      auto: { machine: "desktop" },
    };
    await show("run", false, { hosts: ["desktop", "laptop", "vps-1"] });

    const machine = screen.getByRole("combobox", { name: /Machine/ });
    expect(machine.textContent).toContain("Auto");
    fireEvent.click(machine);
    const auto = await screen.findByRole("option", { name: /Auto/ });
    await waitFor(() => expect(auto.textContent).toContain("desktop next"));
    expect(
      screen.getByRole("option", { name: /^desktop/ }).textContent,
    ).toContain("1 of 2 free");
    expect(
      screen.getByRole("option", { name: /laptop/ }).textContent,
    ).toContain("Offline");
    const refused = screen.getByRole("option", { name: /vps-1/ });
    expect(refused.textContent).toContain("Claude is not signed in");
    expect(refused.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(screen.getByRole("option", { name: /laptop/ }));
    fireEvent.click(screen.getByTestId("prompt-run-submit"));
    await waitFor(() => expect(submitted).toHaveLength(1));
    expect(submitted[0]).toMatchObject({ host: "laptop" });
  });

  it("sends Auto as `*` when it is picked over the machine the prompt stores (#Q6755)", async ({
    expect,
  }) => {
    world.agentHosts = [{ slug: "desktop" }, { slug: "laptop" }];
    await show("run", false, {
      hosts: ["desktop", "laptop"],
      stored: { host: "laptop" },
    });
    const machine = screen.getByRole("combobox", { name: /Machine/ });
    await waitFor(() => expect(machine.textContent).toContain("laptop"));
    fireEvent.click(machine);
    fireEvent.click(await screen.findByRole("option", { name: /Auto/ }));
    await waitFor(() => expect(machine.textContent).toContain("Auto"));
    fireEvent.click(screen.getByTestId("prompt-run-submit"));
    await waitFor(() => expect(submitted).toHaveLength(1));
    expect(submitted[0].host).toBe("*");
  });

  it("says Auto would wait when no machine fits the run now (#Q6755)", async ({
    expect,
  }) => {
    world.placement = {
      items: [{ host: "desktop", slots: { free: 0, total: 1 } }],
      auto: { waits: true },
    };
    await show("run");
    fireEvent.click(screen.getByRole("combobox", { name: /Machine/ }));
    const auto = await screen.findByRole("option", { name: /Auto/ });
    await waitFor(() => expect(auto.textContent).toContain("Would wait"));
    // A full machine stays a choice: the run waits for it.
    expect(
      screen
        .getByRole("option", { name: /^desktop/ })
        .getAttribute("aria-disabled"),
    ).not.toBe("true");
  });

  it("starts on the first option, and asks once more before a run that takes one needing a confirmation (#Q6102)", async ({
    expect,
  }) => {
    const stored = {
      title: "Ship",
      args: [
        {
          name: "mode",
          type: "choice",
          accepts: ["dry-run", "real"],
          confirm: ["real"],
        },
      ],
    };
    world.members = [
      { value: "dry-run", label: "dry-run" },
      { value: "real", label: "real" },
    ];
    await show("run", false, { stored: stored as never });
    const select = () =>
      screen
        .getAllByRole("combobox")
        .find((it) => /dry-run|real/.test(it.textContent ?? "")) as HTMLElement;
    await waitFor(() => expect(select()).toBeTruthy());
    fireEvent.click(screen.getByTestId("prompt-run-submit"));
    await waitFor(() => expect(submitted).toHaveLength(1));
    expect(submitted[0]).toMatchObject({ args: { mode: "dry-run" } });
    expect(submitted[0]).not.toHaveProperty("confirm");

    fireEvent.click(select());
    fireEvent.click(await screen.findByRole("option", { name: "real" }));
    fireEvent.click(screen.getByTestId("prompt-run-submit"));
    const asked = await screen.findByRole("alertdialog");
    expect(asked.textContent).toContain("Ship");
    expect(asked.textContent).toContain("real");
    expect(submitted).toHaveLength(1);
    fireEvent.click(within(asked).getByRole("button", { name: "Run" }));
    await waitFor(() => expect(submitted).toHaveLength(2));
    expect(submitted[1]).toMatchObject({
      args: { mode: "real" },
      confirm: true,
    });
  });
});
