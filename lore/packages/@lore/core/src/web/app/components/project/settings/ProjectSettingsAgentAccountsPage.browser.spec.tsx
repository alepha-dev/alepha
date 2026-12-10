import { DialogProvider } from "@alepha/ui";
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
import { LinkProvider } from "alepha/server/links";
import { setupJsdomMocks } from "alepha/testing/react";
import { afterEach, beforeAll, describe, it } from "vitest";

import { projectFixture } from "../../../../../testing/projectFixture.ts";
import { virtualClientFake } from "../../../../../testing/virtualClientFake.ts";
import { currentProjectAtom } from "../../../atoms/currentProjectAtom.ts";
import { I18n } from "../../../services/I18n.ts";
import ProjectSettingsAgentAccountsPage from "./ProjectSettingsAgentAccountsPage.tsx";

const OWN = "00000000-0000-4000-8000-0000000000a1";
const LENT = "00000000-0000-4000-8000-0000000000b1";
const GONE = "00000000-0000-4000-8000-0000000000c1";

const account = (over: Record<string, unknown>) => ({
  agent: "claude",
  kind: "subscription",
  hint: "abcd",
  createdAt: "2026-11-01T10:00:00.000Z",
  home: { id: 7, title: "Acme", slug: "acme" },
  isHome: true,
  isDefault: false,
  lentTo: [],
  ...over,
});

const world = {
  calls: [] as Array<{ action: string; request: unknown }>,
  /** The host agent the list says is the default (#Q4914). */
  defaultAgent: undefined as string | undefined,
  /** What the default Agent host reports signed in. */
  hostTools: [] as unknown[],
};

class FakeLinkProvider extends LinkProvider {
  // matches the real client's own loose virtual-action shape
  override client(): any {
    const record =
      (action: string) =>
      async (request: unknown): Promise<unknown> => {
        world.calls.push({ action, request });
        return action === "deleteAgentAccount" ? { ok: true } : account({});
      };
    return virtualClientFake({
      listAgentAccounts: async () => ({
        items: [
          account({
            id: OWN,
            name: "team-max",
            isDefault: true,
            createdBy: { id: OWN, name: "Ada" },
            lastUsedAt: "2026-11-29T10:00:00.000Z",
            lentTo: [{ id: 9, title: "Docs", slug: "docs" }],
          }),
          account({
            id: LENT,
            name: "infra-key",
            kind: "api_key",
            hint: "wxyz",
            home: { id: 8, title: "Infra", slug: "infra" },
            isHome: false,
            lentTo: undefined,
          }),
          account({
            id: GONE,
            name: "old-token",
            hint: "0000",
            revokedAt: "2026-11-20T10:00:00.000Z",
          }),
        ].map((it) => (world.defaultAgent ? { ...it, isDefault: false } : it)),
        ...(world.defaultAgent ? { defaultAgent: world.defaultAgent } : {}),
      }),
      listProjectAgentHosts: async () => ({
        items: [
          {
            id: "00000000-0000-4000-8000-0000000000d1",
            slug: "desktop",
            status: "available",
            default: true,
            agents: ["claude", "antigravity"],
            tools: world.hostTools,
          },
        ],
      }),
      setDefaultHostAgent: async (request: {
        body: { agent: string };
      }): Promise<unknown> => {
        world.calls.push({ action: "setDefaultHostAgent", request });
        world.defaultAgent = request.body.agent;
        return { defaultAgent: request.body.agent };
      },
      createAgentAccount: record("createAgentAccount"),
      revokeAgentAccount: record("revokeAgentAccount"),
      setDefaultAgentAccount: record("setDefaultAgentAccount"),
      deleteAgentAccount: record("deleteAgentAccount"),
    });
  }
}

/**
 * Settings > General > Agent accounts (#Q4637): the project's own accounts
 * and the ones lent to it, never a secret, the default badged and a revoked
 * one greyed; Add sends the secret once, and the rank decides what is
 * offered.
 */
describe("ProjectSettingsAgentAccountsPage", () => {
  beforeAll(() => {
    setupJsdomMocks();
  });

  let alepha: Alepha | undefined;

  afterEach(async () => {
    cleanup();
    world.calls = [];
    world.defaultAgent = undefined;
    world.hostTools = [];
    await alepha?.stop();
    alepha = undefined;
  });

  const show = async (permissions?: string[]) => {
    alepha = Alepha.create()
      .with(AlephaLogger)
      .with(AlephaDateTime)
      .with({ provide: LinkProvider, use: FakeLinkProvider })
      .with(AlephaReact)
      .with(AlephaReactI18n)
      .with(I18n);
    await alepha.start();
    await alepha.inject(I18nProvider).setLang("en");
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
          <ProjectSettingsAgentAccountsPage />
        </DialogProvider>
      </AlephaContext.Provider>,
    );
    // Drawn once the list is read.
    await waitFor(() => {
      if (screen.queryAllByTestId("agent-account-row").length !== 3) {
        throw new Error("the three accounts are not drawn yet");
      }
    });
  };

  const rowOf = (name: string) =>
    [...document.querySelectorAll("tbody tr")].find((row) =>
      row.textContent?.includes(name),
    ) as HTMLElement;

  const openRowMenu = async (name: string) => {
    fireEvent.click(
      within(rowOf(name)).getByRole("button", { name: "Open row actions" }),
    );
    return await waitFor(() => {
      const found = [...document.querySelectorAll('[role="menuitem"]')];
      if (found.length === 0) throw new Error("the row menu is not open yet");
      return found;
    });
  };

  it("lists own and lent accounts by kind, masked hint, author, origin and default, a revoked one marked", async ({
    expect,
  }) => {
    await show();

    const own = rowOf("team-max").textContent ?? "";
    expect(own).toContain("Subscription");
    expect(own).toContain("...abcd");
    expect(own).toContain("Ada");
    expect(own).toContain("This project");
    expect(own).toContain("lent to Docs");
    expect(
      within(rowOf("team-max")).getByTestId("agent-account-default"),
    ).toBeTruthy();

    const lent = rowOf("infra-key").textContent ?? "";
    expect(lent).toContain("API key");
    expect(lent).toContain("...wxyz");
    expect(lent).toContain("Lent by Infra");
    expect(lent).toContain("never used");
    expect(lent).not.toContain("Default");

    expect(
      within(rowOf("team-max"))
        .getByTestId("agent-avatar")
        .getAttribute("data-agent"),
    ).toBe("claude");
    expect(
      within(rowOf("infra-key"))
        .getByTestId("agent-avatar")
        .getAttribute("data-agent"),
    ).toBe("claude");
    expect(
      within(rowOf("old-token")).getByTestId("agent-account-revoked"),
    ).toBeTruthy();
    expect(
      within(rowOf("old-token"))
        .getByTestId("agent-account-row")
        .className.includes("opacity-60"),
    ).toBe(true);
    // Exactly one default.
    expect(screen.getAllByTestId("agent-account-default")).toHaveLength(1);
  });

  it("adds an account with its secret in a password field, and shows the CLI line that adds one without pasting it", async ({
    expect,
  }) => {
    await show();
    fireEvent.click(screen.getByRole("button", { name: "Add an account" }));
    await screen.findByTestId("agent-account-add-dialog");

    const secret = screen.getByTestId("agent-account-add-secret");
    expect(secret.getAttribute("type")).toBe("password");
    expect(screen.getByText(/claude setup-token/)).toBeTruthy();

    fireEvent.change(screen.getByTestId("agent-account-add-name"), {
      target: { value: "ci-bot" },
    });
    fireEvent.change(secret, {
      target: { value: "sk-ant-oat01-0123456789abcdef" },
    });
    await waitFor(() =>
      expect(screen.getByTestId("agent-account-add-command").textContent).toBe(
        'lore agent account add "ci-bot" --claude',
      ),
    );

    fireEvent.click(screen.getByTestId("agent-account-add-submit"));
    await waitFor(() =>
      expect(world.calls.map((it) => it.action)).toContain(
        "createAgentAccount",
      ),
    );
    expect(
      world.calls.find((it) => it.action === "createAgentAccount")?.request,
    ).toEqual({
      params: { projectId: 7 },
      body: {
        name: "ci-bot",
        kind: "subscription",
        secret: "sk-ant-oat01-0123456789abcdef",
      },
    });
  });

  it("adds a Copilot account: a GitHub token, with the --copilot line (#Q4648)", async ({
    expect,
  }) => {
    await show();
    fireEvent.click(screen.getByRole("button", { name: "Add an account" }));
    await screen.findByTestId("agent-account-add-dialog");
    fireEvent.click(screen.getByText("GitHub token (Copilot)"));
    await screen.findByText(
      /fine-grained GitHub token with the Copilot permission/,
    );
    fireEvent.change(screen.getByTestId("agent-account-add-name"), {
      target: { value: "copilot-bot" },
    });
    fireEvent.change(screen.getByTestId("agent-account-add-secret"), {
      target: { value: "github_pat_11AAAA0123456789abcdef" },
    });
    await waitFor(() =>
      expect(screen.getByTestId("agent-account-add-command").textContent).toBe(
        'lore agent account add "copilot-bot" --copilot',
      ),
    );
    fireEvent.click(screen.getByTestId("agent-account-add-submit"));
    await waitFor(() =>
      expect(
        world.calls.find((it) => it.action === "createAgentAccount")?.request,
      ).toEqual({
        params: { projectId: 7 },
        body: {
          name: "copilot-bot",
          kind: "github_token",
          secret: "github_pat_11AAAA0123456789abcdef",
        },
      }),
    );
  });

  it("revokes an account only after a confirm saying its jobs fail from then on", async ({
    expect,
  }) => {
    await show();
    const items = await openRowMenu("team-max");
    const labels = items.map((item) => item.textContent);
    // The default is not offered to become the default again.
    expect(labels).not.toContain("Set as default");
    expect(labels).toEqual(
      expect.arrayContaining([
        "Rename",
        "Lend to a project",
        "Stop lending",
        "Revoke",
        "Delete",
      ]),
    );
    fireEvent.click(items.find((item) => item.textContent === "Revoke")!);

    const confirm = await screen.findByRole("alertdialog");
    expect(confirm.textContent).toContain("Jobs using it fail from then on.");
    expect(world.calls).toHaveLength(0);
    fireEvent.click(within(confirm).getByRole("button", { name: "Revoke" }));
    await waitFor(() =>
      expect(world.calls.map((it) => it.action)).toEqual([
        "revokeAgentAccount",
      ]),
    );
    expect(world.calls[0].request).toEqual({
      params: { projectId: 7, account: OWN },
    });
  });

  it("offers a lent account Set as default and Stop borrowing, a revoked one Delete only", async ({
    expect,
  }) => {
    await show();
    const lent = (await openRowMenu("infra-key")).map(
      (item) => item.textContent,
    );
    expect(lent).toEqual(["Set as default", "Stop borrowing"]);
    fireEvent.keyDown(document.activeElement ?? document.body, {
      key: "Escape",
    });
    await waitFor(() =>
      expect(document.querySelectorAll('[role="menuitem"]')).toHaveLength(0),
    );

    const revoked = (await openRowMenu("old-token")).map(
      (item) => item.textContent,
    );
    expect(revoked).toEqual(["Delete"]);
  });

  it("disables Add and offers no row action to a rank that may only read", async ({
    expect,
  }) => {
    await show(["project:read", "agent_account:read"]);
    expect(
      screen
        .getByRole("button", { name: "Add an account" })
        .hasAttribute("disabled"),
    ).toBe(true);
    expect(
      within(rowOf("team-max")).queryByRole("button", {
        name: "Open row actions",
      }),
    ).toBeNull();
  });

  it("merges host sign-ins into the accounts table with their logo, kind, host, quota and Set as default only (#Q4914, #Q4921)", async ({
    expect,
  }) => {
    world.hostTools = [
      {
        name: "antigravity",
        kind: "agent",
        found: true,
        signedIn: true,
        quota: [
          {
            group: "Gemini",
            label: "5h",
            usedPercent: 40,
            resetsAt: "2026-12-10T18:00:00.000Z",
          },
        ],
      },
      { name: "claude", kind: "agent", found: true, signedIn: false },
      { name: "gh", kind: "tool", found: true, signedIn: true },
    ];
    await show();
    // Separate card is gone.
    expect(screen.queryByTestId("host-agents")).toBeNull();

    // Only the signed-in agent joins the DataTable (not signed-out Claude, not gh tool).
    const hostCell = await screen.findByTestId("host-agent-row");
    expect(hostCell.getAttribute("data-agent")).toBe("antigravity");
    const hostRow = rowOf("Antigravity (host)");
    expect(hostRow).toBeTruthy();
    expect(hostRow.textContent).toContain("Antigravity (host)");
    expect(hostRow.textContent).toContain("Host sign-in");
    expect(within(hostRow).getByTestId("host-agent-origin").textContent).toBe(
      "Host: desktop",
    );
    expect(
      within(hostRow).getByTestId("agent-avatar").getAttribute("data-agent"),
    ).toBe("antigravity");
    expect(within(hostRow).getByTestId("agent-quota-bar")).toBeTruthy();
    expect(within(hostRow).queryByTestId("agent-account-default")).toBeNull();

    // Host row menu offers Set as default only (no rename, lend, revoke, delete).
    const items = await openRowMenu("Antigravity (host)");
    expect(items.map((item) => item.textContent)).toEqual(["Set as default"]);

    fireEvent.click(items[0]!);
    await waitFor(() =>
      expect(world.calls).toContainEqual({
        action: "setDefaultHostAgent",
        request: { params: { projectId: 7 }, body: { agent: "antigravity" } },
      }),
    );
    // One Default across the whole table: moves from team-max to Antigravity (host).
    await waitFor(() =>
      expect(
        within(rowOf("Antigravity (host)")).getByTestId(
          "agent-account-default",
        ),
      ).toBeTruthy(),
    );
    expect(screen.getAllByTestId("agent-account-default")).toHaveLength(1);
    expect(
      within(rowOf("team-max")).queryByTestId("agent-account-default"),
    ).toBeNull();
    // Already default -> no row actions left on the host row.
    expect(
      within(rowOf("Antigravity (host)")).queryByRole("button", {
        name: "Open row actions",
      }),
    ).toBeNull();
  });

  it("still lists a signed-out default host agent in the table, dimmed with its signed-out badge (#Q4914, #Q4921)", async ({
    expect,
  }) => {
    world.defaultAgent = "antigravity";
    world.hostTools = [
      { name: "antigravity", kind: "agent", found: true, signedIn: false },
    ];
    await show();
    const cell = await screen.findByTestId("host-agent-row");
    expect(cell.getAttribute("data-agent")).toBe("antigravity");
    expect(cell.className).toContain("opacity-60");
    const row = rowOf("Antigravity (host)");
    expect(within(row).getByTestId("agent-account-default")).toBeTruthy();
    expect(
      within(row).getByTestId("host-agent-signed-out").textContent,
    ).toContain("Signed out on desktop");
    expect(
      within(row).queryByRole("button", { name: "Open row actions" }),
    ).toBeNull();
  });
});
