import { DialogProvider } from "@alepha/ui";
import {
  act,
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
import { LinkProvider } from "alepha/server/links";
import { setupJsdomMocks } from "alepha/testing/react";
import { afterEach, beforeAll, describe, it } from "vitest";

import { projectFixture } from "../../../../../testing/projectFixture.ts";
import { virtualClientFake } from "../../../../../testing/virtualClientFake.ts";
import { currentProjectAtom } from "../../../atoms/currentProjectAtom.ts";
import { AccountProviderUiRegistry } from "../../../registries/AccountProviderUiRegistry.ts";
import { I18n } from "../../../services/I18n.ts";
import ProjectSettingsAccountsPage from "./ProjectSettingsAccountsPage.tsx";

const CF = "00000000-0000-4000-8000-0000000000a1";
const CLAUDE = "00000000-0000-4000-8000-0000000000b1";
const GONE = "00000000-0000-4000-8000-0000000000c1";
const GITHUB = "00000000-0000-4000-8000-0000000000d1";
const PRO = "00000000-0000-4000-8000-0000000000b2";

const account = (over: Record<string, unknown>) => ({
  provider: "claude",
  capabilities: ["agent"],
  accountCapabilities: ["agent"],
  config: {},
  hint: "abcd",
  status: "active",
  createdAt: "2026-11-01T10:00:00.000Z",
  home: { id: 7, title: "Acme", slug: "acme" },
  isHome: true,
  defaultFor: [],
  lentTo: [],
  ...over,
});

const world = {
  calls: [] as Array<{ action: string; request: unknown }>,
  /** What team-max's last jobs reported (#Q5010). */
  quota: undefined as unknown[] | undefined,
  defaultAgent: undefined as string | undefined,
  /** The project's Agent hosts, with their sign-ins (#Q5157, #Q5158). */
  hosts: [] as unknown[],
  /** team-max out of credit, when a spec says so (#Q5162). */
  exhaustion: undefined as unknown,
  /** A GitHub code account as a fourth row, when a spec says so (#Q5263). */
  github: false,
  /** A second Claude account, team-pro, when a spec says so (#Q5932). */
  pro: false,
  /** The account marked as the agent default (#Q5932). */
  agentDefault: "team-max",
  /** Holds every list read until resolved, when a spec sets it (#Q5932). */
  gate: undefined as Promise<void> | undefined,
};

const accountsOf = () => [
  account({
    id: CF,
    name: "cf-prod",
    provider: "cloudflare",
    capabilities: ["deploy", "ingress"],
    accountCapabilities: ["deploy", "ingress"],
    config: { accountId: "0123" },
    hint: "wxyz",
    defaultFor: ["deploy"],
    lentTo: [{ id: 9, title: "Docs", slug: "docs" }],
  }),
  account({
    id: CLAUDE,
    name: "team-max",
    config: { kind: "subscription" },
    defaultFor: world.agentDefault === "team-max" ? ["agent"] : [],
    ...(world.quota ? { quota: world.quota } : {}),
    ...(world.exhaustion ? { exhaustion: world.exhaustion } : {}),
    home: { id: 8, title: "Infra", slug: "infra" },
    isHome: false,
    lentTo: undefined,
  }),
  ...(world.pro
    ? [
        account({
          id: PRO,
          name: "team-pro",
          defaultFor: world.agentDefault === "team-pro" ? ["agent"] : [],
        }),
      ]
    : []),
  ...(world.github
    ? [
        account({
          id: GITHUB,
          name: "github-acme",
          provider: "github",
          capabilities: ["code"],
          accountCapabilities: ["code"],
        }),
      ]
    : []),
  account({
    id: GONE,
    name: "old-token",
    hint: "0000",
    status: "revoked",
    revokedAt: "2026-11-20T10:00:00.000Z",
  }),
];

class FakeLinkProvider extends LinkProvider {
  // matches the real client's own loose virtual-action shape
  override client(): any {
    const record =
      (action: string) =>
      async (request: unknown): Promise<unknown> => {
        world.calls.push({ action, request });
        return action === "verifyAccount"
          ? account({ id: CF, name: "cf-prod", status: "invalid" })
          : { ok: true };
      };
    return virtualClientFake({
      listAccounts: async () => {
        await world.gate;
        return { items: accountsOf() };
      },
      listAgentAccounts: async () => {
        await world.gate;
        return {
          items: [],
          ...(world.defaultAgent ? { defaultAgent: world.defaultAgent } : {}),
        };
      },
      listProjectAgentHosts: async () => ({ items: world.hosts }),
      setDefaultAccount: async (request: {
        params: { account: string };
        body: { capability: string };
      }) => {
        world.calls.push({ action: "setDefaultAccount", request });
        if (request.body.capability === "agent") {
          world.agentDefault =
            request.params.account === PRO ? "team-pro" : "team-max";
          world.defaultAgent = undefined;
        }
        return { ok: true };
      },
      setDefaultHostAgent: async (request: { body: { agent: string } }) => {
        world.calls.push({ action: "setDefaultHostAgent", request });
        world.defaultAgent = request.body.agent;
        return { defaultAgent: request.body.agent };
      },
      updateAccount: record("updateAccount"),
      verifyAccount: record("verifyAccount"),
      revokeAccount: record("revokeAccount"),
      deleteAccount: record("deleteAccount"),
      unlendAccount: record("unlendAccount"),
      getProjectGitHubAccountInstallLink: async (request: unknown) => {
        world.calls.push({
          action: "getProjectGitHubAccountInstallLink",
          request,
        });
        return {
          url: "https://github.com/apps/lore-acme/installations/new?state=s",
          expiresAt: "2026-12-15T10:10:00.000Z",
        };
      },
    });
  }
}

/**
 * Settings > Hosts > Accounts (#Q4961): one table for every provider, never
 * a secret, the defaults badged per capability, a revoked one greyed, and
 * the rank deciding what is offered.
 */
describe("ProjectSettingsAccountsPage", () => {
  beforeAll(() => {
    setupJsdomMocks();
    // Base UI measures its popup before it opens one, and jsdom ships no
    // ResizeObserver: without it a filter never lists its options.
    globalThis.ResizeObserver ??= class {
      observe() {}
      unobserve() {}
      disconnect() {}
    } as never;
  });

  let alepha: Alepha | undefined;

  afterEach(async () => {
    cleanup();
    world.calls = [];
    world.defaultAgent = undefined;
    world.quota = undefined;
    world.hosts = [];
    world.exhaustion = undefined;
    world.github = false;
    world.pro = false;
    world.agentDefault = "team-max";
    world.gate = undefined;
    localStorage.clear();
    await alepha?.stop();
    alepha = undefined;
  });

  const show = async (lang: "en" | "fr" = "en", permissions?: string[]) => {
    alepha = Alepha.create()
      .with(AlephaLogger)
      .with(AlephaDateTime)
      .with({ provide: LinkProvider, use: FakeLinkProvider })
      .with(AlephaReact)
      .with(AlephaReactI18n)
      .with(I18n)
      .with(AccountProviderUiRegistry);
    await alepha.start();
    await alepha.inject(I18nProvider).setLang(lang);
    alepha.store.set(
      currentProjectAtom,
      projectFixture({
        id: 7,
        title: "Acme",
        slug: "acme",
        ...(permissions ? { permissions } : {}),
      }),
    );
    render(
      <AlephaContext.Provider value={alepha}>
        <DialogProvider>
          <ProjectSettingsAccountsPage />
        </DialogProvider>
      </AlephaContext.Provider>,
    );
    await waitFor(() => {
      if (
        screen.queryAllByTestId("account-row").length !== accountsOf().length
      ) {
        throw new Error("the accounts are not drawn yet");
      }
    });
  };

  const rowOf = (name: string) =>
    [...document.querySelectorAll("tbody tr")].find((row) =>
      row.textContent?.includes(name),
    ) as HTMLElement;

  const openRowMenu = async (name: string) => {
    fireEvent.click(
      within(rowOf(name)).getByRole("button", { name: /row actions/i }),
    );
    return await waitFor(() => {
      const found = [...document.querySelectorAll('[role="menuitem"]')];
      if (found.length === 0) throw new Error("the row menu is not open yet");
      return found;
    });
  };

  it("lists every provider in one table: capabilities, masked hint, status, origin and defaults", async ({
    expect,
  }) => {
    await show();

    const cf = rowOf("cf-prod").textContent ?? "";
    expect(cf).toContain("Cloudflare");
    expect(cf).toContain("Deploy");
    expect(cf).toContain("Ingress");
    expect(cf).toContain("...wxyz");
    expect(cf).toContain("Active");
    expect(cf).toContain("This project");
    expect(cf).toContain("lent to Docs");
    expect(
      within(rowOf("cf-prod")).getByTestId("account-default").textContent,
    ).toBe("Default: Deploy");
    // Cloudflare's own mark, not the generic cloud (#Q5156).
    expect(
      within(rowOf("cf-prod"))
        .getByTestId("provider-avatar")
        .getAttribute("data-provider"),
    ).toBe("cloudflare");
    expect(
      within(rowOf("cf-prod")).getByTestId("provider-avatar-icon"),
    ).toBeTruthy();

    const claude = rowOf("team-max").textContent ?? "";
    expect(claude).toContain("Claude, Subscription");
    expect(claude).toContain("Lent by Infra");
    expect(claude).toContain("Default: Agent");

    expect(rowOf("old-token").textContent).toContain("Revoked");
    // Never more than the hint: no secret field exists to leak.
    expect(document.body.textContent).not.toMatch(/token:|secret:/i);
  });

  it("draws a GitHub account with GitHub's mark, not the generic cloud (#Q5263)", async ({
    expect,
  }) => {
    world.github = true;
    await show();

    expect(
      within(rowOf("github-acme"))
        .getByTestId("provider-avatar")
        .getAttribute("data-provider"),
    ).toBe("github");
    expect(
      within(rowOf("github-acme")).getByTestId("provider-avatar-icon"),
    ).toBeTruthy();
  });

  it("hides the agent default badge while a host agent is the default (#Q4914)", async ({
    expect,
  }) => {
    world.defaultAgent = "claude";
    await show();
    await waitFor(() =>
      expect(
        within(rowOf("team-max")).queryByTestId("account-default"),
      ).toBeNull(),
    );
  });

  it("lists the sign-ins of every machine Auto may take, each naming its machine, and none of a By name one (#Q6755)", async ({
    expect,
  }) => {
    world.hosts = [
      {
        slug: "nfo1",
        newRuns: "auto",
        tools: [{ kind: "agent", name: "claude", found: true, signedIn: true }],
      },
      {
        slug: "spare-box",
        newRuns: "spare",
        tools: [{ kind: "agent", name: "codex", found: true, signedIn: true }],
      },
      {
        slug: "lab",
        newRuns: "named",
        tools: [
          { kind: "agent", name: "gemini-cli", found: true, signedIn: true },
        ],
      },
    ];
    await show();
    await waitFor(() =>
      expect(screen.getAllByTestId("host-agent-row")).toHaveLength(2),
    );
    const rows = screen
      .getAllByTestId("host-agent-row")
      .map((row) => row.closest("tr")?.textContent ?? "");
    expect(rows.some((it) => it.includes("nfo1"))).toBe(true);
    expect(rows.some((it) => it.includes("spare-box"))).toBe(true);
    expect(rows.some((it) => it.includes("lab"))).toBe(false);
  });

  it("sets a default per capability, verifies, and keeps only Delete on a revoked one", async ({
    expect,
  }) => {
    await show();

    const items = await openRowMenu("cf-prod");
    const labels = items.map((it) => it.textContent);
    expect(labels).toContain("Verify again");
    expect(labels).toContain("Rotate the secret");
    expect(labels).toContain("Move to a project");
    fireEvent.click(items.find((it) => it.textContent === "Verify again")!);
    await waitFor(() =>
      expect(world.calls.map((it) => it.action)).toContain("verifyAccount"),
    );

    const revoked = (await openRowMenu("old-token")).map(
      (it) => it.textContent,
    );
    expect(revoked).toEqual(["Delete"]);
  });

  describe("while the lists refetch after an action (#Q5932)", () => {
    const drawn = () => screen.queryAllByTestId("account-row").length;

    /**
     * Holds the refetches the next action causes; answers what lets them go.
     */
    const hold = () => {
      let release = () => {};
      world.gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      return () => {
        world.gate = undefined;
        release();
      };
    };

    const choose = async (row: string, label: string) => {
      const item = (await openRowMenu(row)).find(
        (it) => it.textContent === label,
      );
      fireEvent.click(item!);
    };

    const setAgentDefault = async (row: string) => {
      const item = (await openRowMenu(row)).find((it) =>
        it.textContent?.startsWith("Set as default"),
      )!;
      fireEvent.click(item);
      fireEvent.click(await screen.findByRole("menuitem", { name: "Agent" }));
    };

    const called = (action: string) =>
      waitFor(() => {
        if (!world.calls.some((it) => it.action === action)) {
          throw new Error(`${action} was not called yet`);
        }
      });

    const settle = () => new Promise((resolve) => setTimeout(resolve, 50));

    const badge = (name: string) =>
      within(rowOf(name)).queryByTestId("account-default")?.textContent;

    it("keeps the rows when a default moves, then moves the badge", async ({
      expect,
    }) => {
      world.pro = true;
      await show();
      expect(badge("team-max")).toBe("Default: Agent");

      const release = hold();
      await setAgentDefault("team-pro");
      await called("setDefaultAccount");
      await settle();
      expect(drawn()).toBe(4);

      release();
      await waitFor(() => expect(badge("team-pro")).toBe("Default: Agent"));
      expect(badge("team-max")).toBeUndefined();
    });

    it("moves the badge between a host sign-in and an account", async ({
      expect,
    }) => {
      world.hosts = [
        {
          id: "00000000-0000-4000-8000-0000000000e1",
          slug: "agent-1",
          status: "available",
          newRuns: "auto",
          agents: ["copilot"],
          tools: [
            { kind: "agent", name: "copilot", found: true, signedIn: true },
          ],
        },
      ];
      await show();
      await waitFor(() => expect(rowOf("(host)")).toBeTruthy());

      await choose("(host)", "Set as default");
      await waitFor(() => expect(badge("(host)")).toBe("Default: Agent"));
      expect(badge("team-max")).toBeUndefined();

      await setAgentDefault("team-max");
      await waitFor(() => expect(badge("team-max")).toBe("Default: Agent"));
      expect(badge("(host)")).toBeUndefined();
    });

    for (const [row, label, action, confirm] of [
      ["cf-prod", "Verify again", "verifyAccount", undefined],
      ["cf-prod", "Rename", "updateAccount", "Rename"],
      ["cf-prod", "Revoke", "revokeAccount", "Revoke"],
      ["old-token", "Delete", "deleteAccount", "Delete"],
      ["team-max", "Stop borrowing", "unlendAccount", undefined],
    ] as const) {
      it(`keeps the rows after ${label}`, async ({ expect }) => {
        await show();
        const release = hold();
        await choose(row, label);
        if (action !== "verifyAccount") {
          const dialog = await waitFor(() => {
            const found = document.querySelector(
              '[role="alertdialog"], [role="dialog"]',
            );
            if (!found) throw new Error("the dialog is not open yet");
            return found as HTMLElement;
          });
          const input = dialog.querySelector("input");
          if (input) fireEvent.change(input, { target: { value: "cf-live" } });
          const buttons = within(dialog).getAllByRole("button");
          fireEvent.click(
            buttons.find((it) => it.textContent === confirm) ??
              buttons.find((it) => it.textContent !== "Cancel")!,
          );
        }
        await called(action);
        await settle();
        expect(drawn()).toBe(3);
        release();
      });
    }

    it("never shows one project's accounts under the next", async ({
      expect,
    }) => {
      await show();
      const release = hold();
      act(() => {
        alepha!.store.set(
          currentProjectAtom,
          projectFixture({ id: 8, title: "Infra", slug: "infra" }),
        );
      });
      await waitFor(() => expect(drawn()).toBe(0));
      release();
      await waitFor(() => expect(drawn()).toBe(3));
    });
  });

  it("offers a borrowed account only Stop borrowing, and a read-only rank no add", async ({
    expect,
  }) => {
    await show("en", ["account:read"]);
    expect(
      screen
        .getByRole("button", { name: "Add an account" })
        .getAttribute("aria-disabled"),
    ).toBe("true");
    expect(
      within(rowOf("team-max")).queryByRole("button", { name: /row actions/i }),
    ).not.toBeNull();
    const items = (await openRowMenu("team-max")).map((it) => it.textContent);
    expect(items).toEqual(["Stop borrowing"]);
  });

  it("draws a subscription's quota from its last jobs, and a rejected window as limited (#Q5010)", async ({
    expect,
  }) => {
    world.quota = [
      {
        window: "seven_day",
        status: "allowed_warning",
        utilization: 0.94,
        resetsAt: "2099-01-01T00:00:00.000Z",
        seenAt: "2026-12-12T10:00:00.000Z",
      },
      {
        window: "five_hour",
        status: "allowed",
        seenAt: "2026-12-12T10:00:00.000Z",
      },
    ];
    await show();
    const cell = within(rowOf("team-max")).getByTestId("account-quota");
    expect(cell.textContent).toContain("7d");
    expect(cell.textContent).toContain("94%");
    expect(cell.textContent).toContain("as of");
    // No utilization reported for the five-hour window: no bar invented. The
    // reset countdown, in parentheses, is left out: it reads "…d 5h" for an
    // hour a day.
    expect(cell.textContent?.replace(/\([^)]*\)/g, "")).not.toContain("5h");
    cleanup();
    await alepha?.stop();

    world.quota = [
      {
        window: "five_hour",
        status: "rejected",
        utilization: 1,
        resetsAt: "2099-01-01T00:00:00.000Z",
        seenAt: "2026-12-12T10:00:00.000Z",
      },
    ];
    await show();
    expect(
      within(rowOf("team-max")).getByTestId("account-quota-limited")
        .textContent,
    ).toContain("Limited until");
  });

  it("draws a Copilot account's monthly window as month (#Q5257)", async ({
    expect,
  }) => {
    world.quota = [
      {
        window: "monthly",
        status: "allowed",
        utilization: 0.76,
        resetsAt: "2099-01-01T00:00:00.000Z",
        seenAt: "2026-12-16T10:00:00.000Z",
      },
    ];
    await show();
    const cell = within(rowOf("team-max")).getByTestId("account-quota");
    expect(cell.textContent).toContain("month");
    expect(cell.textContent).toContain("76%");
    expect(cell.textContent).not.toContain("monthly");
  });

  it("gives every row a Status badge and puts the quota bars in a Quota column of their own (#Q5158)", async ({
    expect,
  }) => {
    world.quota = [
      {
        window: "seven_day",
        status: "allowed",
        utilization: 0.37,
        resetsAt: "2099-01-01T00:00:00.000Z",
        seenAt: "2026-12-12T10:00:00.000Z",
      },
    ];
    // The default agent is copilot, signed out on the host; claude is
    // signed in there with a weekly window.
    world.defaultAgent = "copilot";
    world.hosts = [
      {
        slug: "box-1",
        newRuns: "auto",
        tools: [
          {
            name: "claude",
            kind: "agent",
            found: true,
            signedIn: true,
            quota: [{ label: "weekly", usedPercent: 38 }],
          },
        ],
      },
    ];
    await show();
    await waitFor(() =>
      expect(screen.getAllByTestId("host-agent-row")).toHaveLength(2),
    );

    const headers = [...document.querySelectorAll("thead th")].map(
      (it) => it.textContent?.trim() ?? "",
    );
    const statusAt = headers.indexOf("Status");
    const quotaAt = headers.indexOf("Quota");
    expect(statusAt).toBeGreaterThan(-1);
    expect(quotaAt).toBe(statusAt + 1);
    const cellOf = (name: string, at: number) =>
      rowOf(name).querySelectorAll("td")[at] as HTMLElement;

    // Status holds a badge alone, on account and host rows alike.
    const accountStatus = cellOf("team-max", statusAt);
    expect(
      within(accountStatus).getByTestId("account-status").textContent,
    ).toBe("Active");
    expect(within(accountStatus).queryByTestId("account-quota")).toBeNull();
    expect(
      within(cellOf("Claude (host)", statusAt)).getByTestId("host-agent-status")
        .textContent,
    ).toBe("Signed in");
    const signedOut = within(cellOf("Copilot (host)", statusAt)).getByTestId(
      "host-agent-signed-out",
    );
    expect(signedOut.textContent).toBe("Signed out");
    expect(signedOut.getAttribute("title")).toContain("box-1");

    // Quota holds the bars, and nothing for a provider that has none.
    expect(
      within(cellOf("team-max", quotaAt)).getByTestId("account-quota")
        .textContent,
    ).toContain("37%");
    expect(cellOf("Claude (host)", quotaAt).textContent).toContain("38%");
    expect(cellOf("cf-prod", quotaAt).textContent).toBe("");
    expect(cellOf("Copilot (host)", quotaAt).textContent).toBe("");
  });

  it("badges an account out of credit, with why and when Lore tries it again (#Q5162)", async ({
    expect,
  }) => {
    world.exhaustion = {
      at: "2026-12-14T23:38:00.000Z",
      reason: "out_of_credit: Credit balance is too low",
      jobId: "3c80827e-0000-4000-8000-000000000000",
      retryAt: "2026-12-15T00:08:00.000Z",
      strikes: 1,
    };
    await show();
    const badge = within(rowOf("team-max")).getByTestId("account-status");
    expect(badge.textContent).toBe("Out of credit");
    expect(badge.getAttribute("title")).toContain("Credit balance is too low");
    expect(badge.getAttribute("title")).toContain("tries it again");
  });

  describe("the filter bar (#Q5157)", () => {
    const names = () =>
      [...document.querySelectorAll("tbody tr")]
        .map((row) =>
          row.querySelector(
            '[data-testid="account-row"], [data-testid="host-agent-row"]',
          ),
        )
        .filter((it) => it !== null)
        .map((it) => it!.textContent ?? "");

    /**
     * Pick one option of a filter: opened where it stands on the bar, or
     * added from the menu first.
     */
    const pick = async (filter: string, option: string | RegExp) => {
      if (!screen.queryByRole("combobox", { name: filter })) {
        fireEvent.keyDown(screen.getByRole("button", { name: "Filter" }), {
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

    /**
     * Three accounts (one lent out, one lent in, one revoked) and a Claude
     * sign-in on the default Agent host, nfo1.
     */
    const showMixed = async () => {
      world.hosts = [
        {
          slug: "nfo1",
          newRuns: "auto",
          tools: [
            { kind: "agent", name: "claude", found: true, signedIn: true },
          ],
        },
      ];
      await show();
      await waitFor(() => {
        if (!screen.queryByTestId("host-agent-row")) {
          throw new Error("the host sign-in is not drawn yet");
        }
      });
    };

    const expectRows = async (expected: string[]) =>
      await waitFor(() => {
        const got = names();
        if (
          got.length !== expected.length ||
          !expected.every((name) => got.some((it) => it.includes(name)))
        ) {
          throw new Error(`rows ${JSON.stringify(got)}`);
        }
      });

    it("narrows to the host sign-ins, by kind or by host", async () => {
      await showMixed();
      await expectRows(["cf-prod", "team-max", "old-token", "(host)"]);
      await pick("Kind", "Host sign-in");
      await expectRows(["(host)"]);
      cleanup();
      await alepha?.stop();
      localStorage.clear();

      await showMixed();
      await pick("Host", "nfo1");
      await expectRows(["(host)"]);
    });

    it("narrows by origin: the project's own, lent out, lent to it", async () => {
      await showMixed();
      await pick("Origin", "This project");
      await expectRows(["cf-prod", "old-token"]);
      cleanup();
      await alepha?.stop();
      localStorage.clear();

      await showMixed();
      await pick("Origin", "Lent out");
      await expectRows(["cf-prod"]);
      cleanup();
      await alepha?.stop();
      localStorage.clear();

      await showMixed();
      await pick("Origin", "Lent to this project");
      await expectRows(["team-max"]);
    });

    it("narrows by provider and by capability, host sign-ins included", async () => {
      await showMixed();
      await pick("Provider", "Cloudflare");
      await expectRows(["cf-prod"]);
      cleanup();
      await alepha?.stop();
      localStorage.clear();

      await showMixed();
      await pick("Capability", "Agent");
      await expectRows(["team-max", "old-token", "(host)"]);
      cleanup();
      await alepha?.stop();
      localStorage.clear();

      await showMixed();
      await pick("Capability", "Ingress");
      await expectRows(["cf-prod"]);
    });
  });

  it("adds a GitLab account with its address and token kind, and a GitHub one through the App (#Q4972)", async ({
    expect,
  }) => {
    await show();
    fireEvent.click(screen.getByRole("button", { name: "Add an account" }));
    const dialog = await screen.findByTestId("account-add-dialog");
    fireEvent.click(within(dialog).getByText("GitLab", { exact: true }));
    await within(dialog).findByText("GitLab address");
    expect(
      within(dialog).getByText(/reaches one project: the one to prefer/),
    ).toBeTruthy();
    fireEvent.click(within(dialog).getByText("Group", { exact: true }));
    await within(dialog).findByText(/lending the account lends all of them/);

    fireEvent.click(within(dialog).getByText("GitHub", { exact: true }));
    const install = await within(dialog).findByRole("button", {
      name: "Install the GitHub App",
    });
    expect(within(dialog).queryByText("GitLab address")).toBeNull();
    fireEvent.click(install);
    await waitFor(() => {
      expect(world.calls.map((it) => it.action)).toContain(
        "getProjectGitHubAccountInstallLink",
      );
    });
  });

  it("empties what was typed for a provider when another is chosen (#Q6521)", async ({
    expect,
  }) => {
    await show();
    fireEvent.click(screen.getByRole("button", { name: "Add an account" }));
    const dialog = await screen.findByTestId("account-add-dialog");
    const field = (id: string) =>
      within(dialog).getByTestId(id) as HTMLInputElement;
    const pick = (label: string) =>
      fireEvent.click(within(dialog).getByText(label, { exact: true }));

    pick("GitLab");
    const address = (await within(dialog).findByLabelText(
      /^GitLab address/,
    )) as HTMLInputElement;
    fireEvent.change(address, { target: { value: "https://git.example.com" } });
    pick("Group");
    fireEvent.change(field("account-add-name"), {
      target: { value: "acme-gitlab" },
    });
    fireEvent.change(field("account-add-secret"), {
      target: { value: "glpat-0123456789abcdef" },
    });
    await waitFor(() => {
      const command = field("account-add-command").textContent;
      expect(command).toContain('"acme-gitlab"');
      expect(command).toContain("https://git.example.com");
    });

    // The provider already chosen, clicked again, keeps everything.
    pick("GitLab");
    await waitFor(() => {
      expect(field("account-add-name").value).toBe("acme-gitlab");
      expect(field("account-add-secret").value).toBe("glpat-0123456789abcdef");
      expect(address.value).toBe("https://git.example.com");
    });

    pick("Claude");
    await waitFor(() => {
      expect(field("account-add-name").value).toBe("");
      expect(field("account-add-secret").value).toBe("");
    });
    expect(field("account-add-command").textContent).toContain('"<name>"');
    expect(
      (field("account-add-submit") as unknown as HTMLButtonElement).disabled,
    ).toBe(true);

    pick("GitLab");
    await waitFor(() => {
      expect(
        (within(dialog).getByLabelText(/^GitLab address/) as HTMLInputElement)
          .value,
      ).toBe("");
    });
    // The token kind is back on the project's.
    expect(
      within(dialog).getByText(/reaches one project: the one to prefer/),
    ).toBeTruthy();
    expect(field("account-add-name").value).toBe("");
    expect(field("account-add-secret").value).toBe("");
  });

  it("speaks French", async ({ expect }) => {
    await show("fr");
    const cf = rowOf("cf-prod").textContent ?? "";
    expect(cf).toContain("Déploiement");
    expect(cf).toContain("Actif");
    expect(cf).toContain("Ce projet");
    expect(rowOf("team-max").textContent).toContain("Prêté par Infra");
    expect(
      screen.getByRole("button", { name: "Ajouter un compte" }),
    ).toBeTruthy();
  });
});
