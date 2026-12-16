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
import { $page, AlephaReactRouter } from "alepha/react/router";
import { LinkProvider } from "alepha/server/links";
import { setupJsdomMocks } from "alepha/testing/react";
import { afterEach, beforeAll, describe, it } from "vitest";

import { projectFixture } from "../../../../../testing/projectFixture.ts";
import { virtualClientFake } from "../../../../../testing/virtualClientFake.ts";
import { currentProjectAtom } from "../../../atoms/currentProjectAtom.ts";
import { I18n } from "../../../services/I18n.ts";
import ProjectSettingsMachinesPage from "./ProjectSettingsMachinesPage.tsx";

const machine = (over: Record<string, unknown>) => ({
  id: "00000000-0000-4000-8000-0000000000a1",
  slug: "ovh-2",
  createdAt: "2026-12-01T10:00:00.000Z",
  homeProjectId: 7,
  homeProjectSlug: "acme",
  home: true,
  projectIds: [7],
  online: true,
  enrolled: true,
  lastSeenAt: "2026-12-13T10:00:00.000Z",
  version: "1.3.0",
  modules: ["metrics", "apps"],
  ingress: "caddy",
  targetVersion: "1.4.0",
  upgradable: true,
  configRevision: 0,
  can: { update: true, delete: true, lend: true },
  ...over,
});

/**
 * The console each row links to (#Q5091).
 */
class Routes {
  machineOverview = $page({
    name: "machineOverview",
    path: "/:projectSlug/machines/:machineSlug",
    component: () => null,
  });
}

const world = { calls: [] as Array<{ action: string; request: unknown }> };

class FakeLinkProvider extends LinkProvider {
  override client(): any {
    const record =
      (action: string, answer: unknown) =>
      async (request: unknown): Promise<unknown> => {
        world.calls.push({ action, request });
        return answer;
      };
    return virtualClientFake({
      listMachines: async () => ({
        items: [
          machine({}),
          machine({
            id: "00000000-0000-4000-8000-0000000000b1",
            slug: "box",
            home: false,
            homeProjectSlug: "infra",
            online: false,
            version: "1.4.0",
            upgradable: false,
            ingress: "none",
            modules: ["runners"],
            can: { update: false, delete: false, lend: false },
          }),
        ],
      }),
      // Where each machine's jobs get each agent's sign-in (#Q5288).
      listProjectAgentHosts: async () => ({
        items: [
          {
            id: "00000000-0000-4000-8000-0000000000a1",
            slug: "ovh-2",
            default: true,
            agents: ["claude", "copilot", "antigravity"],
            tools: [
              { name: "claude", kind: "agent", found: true, signIn: "host" },
              {
                name: "copilot",
                kind: "agent",
                found: true,
                signedIn: false,
                signIn: "account",
                projectAccount: "team-copilot",
              },
              {
                name: "antigravity",
                kind: "agent",
                found: true,
                signedIn: false,
                signIn: "needed",
              },
              { name: "gh", kind: "tool", found: true, signIn: "token" },
            ],
          },
          {
            id: "00000000-0000-4000-8000-0000000000b1",
            slug: "box",
            default: false,
            agents: ["claude"],
            tools: [
              {
                name: "claude",
                kind: "agent",
                found: true,
                signedIn: false,
                signIn: "needed",
              },
              { name: "antigravity", kind: "agent", found: false },
            ],
          },
        ],
      }),
      createMachine: record("createMachine", {
        machine: machine({ slug: "new-one", enrolled: false }),
        enrolmentToken: "mch_enr_secret",
        enrolmentExpiresAt: "2026-12-13T11:00:00.000Z",
      }),
      upgradeMachine: record("upgradeMachine", {
        commandId: "00000000-0000-4000-8000-0000000000c1",
        version: "1.4.0",
      }),
      upgradeAllMachines: record("upgradeAllMachines", {
        queued: [{ slug: "ovh-2", version: "1.4.0" }],
        skipped: [],
      }),
    });
  }
}

/**
 * Settings > Hosts > Machines (#Q4951): state, Bay version with what it may
 * be upgraded to, modules and ingress per row; enrolling shows the install
 * command once; a borrowed machine offers nothing to do.
 */
describe("ProjectSettingsMachinesPage", () => {
  beforeAll(() => {
    setupJsdomMocks();
  });

  let alepha: Alepha | undefined;

  afterEach(async () => {
    cleanup();
    world.calls = [];
    await alepha?.stop();
    alepha = undefined;
  });

  const show = async (lang: "en" | "fr" = "en") => {
    alepha = Alepha.create()
      .with(AlephaLogger)
      .with(AlephaDateTime)
      .with({ provide: LinkProvider, use: FakeLinkProvider })
      .with(AlephaReact)
      .with(AlephaReactRouter)
      .with(AlephaReactI18n)
      .with(I18n);
    alepha.inject(Routes);
    await alepha.start();
    await alepha.inject(I18nProvider).setLang(lang);
    alepha.store.set(
      currentProjectAtom,
      projectFixture({ id: 7, title: "Acme", slug: "acme" }),
    );
    render(
      <AlephaContext.Provider value={alepha}>
        <DialogProvider>
          <ProjectSettingsMachinesPage />
        </DialogProvider>
      </AlephaContext.Provider>,
    );
    await waitFor(() => {
      if (screen.queryAllByTestId("machine-slug").length !== 2) {
        throw new Error("the two machines are not drawn yet");
      }
    });
  };

  const rowOf = (name: string) =>
    [...document.querySelectorAll("tbody tr")].find((row) =>
      row.textContent?.includes(name),
    ) as HTMLElement;

  it("draws state, version, upgrade, modules and ingress per machine", async ({
    expect,
  }) => {
    await show();
    const mine = rowOf("ovh-2").textContent ?? "";
    expect(mine).toContain("Online");
    expect(mine).toContain("1.3.0");
    expect(mine).toContain("1.4.0 available");
    expect(mine).toContain("metrics");
    expect(mine).toContain("caddy");
    const lent = rowOf("box").textContent ?? "";
    expect(lent).toContain("Offline");
    expect(lent).toContain("Lent by infra");
    expect(within(rowOf("box")).queryByTestId("machine-ingress")).toBeNull();
    // Each row opens the machine's console (#Q5091).
    expect(
      within(rowOf("ovh-2")).getByRole("link", { name: "ovh-2" }),
    ).toHaveProperty("pathname", "/acme/machines/ovh-2");
  });

  it("marks each agent from where a job gets its sign-in (#Q5288)", async ({
    expect,
  }) => {
    await show();
    const agentsOf = (name: string) =>
      Object.fromEntries(
        within(rowOf(name))
          .getAllByTestId("machine-agent")
          .map((it) => [it.dataset.agent, it.dataset.state]),
      );
    await waitFor(() => {
      expect(agentsOf("ovh-2")).toEqual({
        claude: "host",
        copilot: "account",
        antigravity: "needed",
      });
    });
    // Signed out on the host, yet fed by the project's account.
    expect(
      within(rowOf("ovh-2")).getByRole("img", {
        name: "Copilot: each job signs in with the account team-copilot",
      }),
    ).toBeTruthy();
    // Only a host-only agent that needs a sign-in warns.
    expect(
      within(rowOf("ovh-2")).getAllByTestId("machine-agent-warning"),
    ).toHaveLength(1);
    expect(
      within(rowOf("ovh-2"))
        .getByTestId("machine-agent-warning")
        .closest("[data-agent]")
        ?.getAttribute("data-agent"),
    ).toBe("antigravity");
    // Missing CLIs are hollow, and Claude's needed sign-in does not warn.
    expect(agentsOf("box")).toEqual({
      claude: "needed",
      copilot: "missing",
      antigravity: "missing",
    });
    expect(
      within(rowOf("box")).queryAllByTestId("machine-agent-warning"),
    ).toHaveLength(0);
  });

  it("enrols a machine and shows its install command once", async ({
    expect,
  }) => {
    await show();
    fireEvent.click(screen.getByRole("button", { name: "Add a machine" }));
    const input = await screen.findByRole("textbox");
    fireEvent.change(input, { target: { value: "new-one" } });
    fireEvent.click(screen.getByRole("button", { name: "Add" }));
    await waitFor(() => {
      expect(document.body.textContent).toContain(
        "LORE_TOKEN=mch_enr_secret sh",
      );
    });
    expect(world.calls[0]).toMatchObject({
      action: "createMachine",
      request: { params: { projectId: 7 }, body: { slug: "new-one" } },
    });
  });

  it("upgrades every machine that can be", async ({ expect }) => {
    await show();
    fireEvent.click(screen.getByRole("button", { name: "Upgrade all" }));
    await waitFor(() => {
      expect(world.calls.map((it) => it.action)).toEqual([
        "upgradeAllMachines",
      ]);
    });
  });

  it("speaks French", async ({ expect }) => {
    await show("fr");
    expect(rowOf("ovh-2").textContent).toContain("En ligne");
    expect(rowOf("box").textContent).toContain("Prêtée par infra");
  });
});
