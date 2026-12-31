import { DialogProvider, Toaster } from "@alepha/ui";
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
import { AlephaDateTime, DateTimeProvider } from "alepha/datetime";
import { AlephaLogger } from "alepha/logger";
import { AlephaContext, AlephaReact } from "alepha/react";
import { AlephaReactI18n, I18nProvider } from "alepha/react/i18n";
import { $page, AlephaReactRouter, ReactRouter } from "alepha/react/router";
import { LinkProvider } from "alepha/server/links";
import { setupJsdomMocks } from "alepha/testing/react";
import { afterEach, beforeAll, describe, it, vi } from "vitest";

import { projectFixture } from "../../../../../testing/projectFixture.ts";
import { virtualClientFake } from "../../../../../testing/virtualClientFake.ts";
import { assistantAskAtom } from "../../../atoms/assistantAskAtom.ts";
import { currentProjectAtom } from "../../../atoms/currentProjectAtom.ts";
import {
  type AgentTextRunDialogProps,
  AgentTextRunSlot,
} from "../../../registries/AgentTextRunSlot.ts";
import { I18n } from "../../../services/I18n.ts";
import { PublicUrl } from "../../../services/PublicUrl.ts";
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

/**
 * Stands in for `@lore/prompts`' Run dialog (#Q5854): a button that says it
 * was clicked, and the text it was handed.
 */
const runWorld = { fill: false, clicks: 0, text: "" };
const recordRun = (text: string) => {
  runWorld.text = text;
};
const clickRun = () => {
  runWorld.clicks++;
};
const FakeRunDialog = (props: AgentTextRunDialogProps) => {
  recordRun(props.text);
  return props.open ? (
    <div data-testid="fake-agent-run-dialog">
      <button type="button" data-testid="fake-run-host" onClick={clickRun}>
        vps-1
      </button>
    </div>
  ) : null;
};

const world = {
  calls: [] as Array<{ action: string; request: unknown }>,
  lentCan: undefined as
    | { update: boolean; delete: boolean; lend: boolean }
    | undefined,
  boxHealth: undefined as
    | {
        state: "healthy" | "warn" | "fail" | "unknown";
        checks: Array<{
          check: string;
          module: string;
          level: "warn" | "fail";
          line: string;
        }>;
      }
    | undefined,
  pendingUpgradeVersion: undefined as string | undefined,
  machines: undefined as Array<Record<string, unknown>> | undefined,
  listMachinesCount: 0,
  waiting: 0,
  ovhVersion: "1.3.0",
  ovhUpgradable: true,
  borrowable: [
    {
      id: "00000000-0000-4000-8000-0000000000e1",
      slug: "paris-edge",
      label: "Paris primary",
      homeProjectId: 9,
      homeProjectSlug: "infra",
      homeProjectTitle: "Infra",
      online: true,
      enrolled: true,
      version: "1.4.0",
      platform: "linux",
      arch: "x64",
      modules: ["apps", "runners"],
      hardware: {
        cpus: 8,
        memoryTotal: 17179869184,
      },
    },
    {
      id: "00000000-0000-4000-8000-0000000000e2",
      slug: "berlin-worker",
      homeProjectId: 11,
      homeProjectSlug: "ops",
      homeProjectTitle: "Ops",
      online: false,
      enrolled: true,
      platform: "linux",
      arch: "arm64",
      modules: ["metrics"],
    },
  ] as Array<Record<string, unknown>>,
};

class FakeLinkProvider extends LinkProvider {
  override client(): any {
    const record =
      (action: string, answer: unknown) =>
      async (request: unknown): Promise<unknown> => {
        world.calls.push({ action, request });
        return answer;
      };
    return virtualClientFake({
      listMachines: async () => {
        world.listMachinesCount += 1;
        return {
          waiting: world.waiting,
          items: world.machines ?? [
            machine({
              // Lent to Shop, which runs a job there (#Q5276).
              projectIds: [7, 9],
              version: world.ovhVersion,
              upgradable: world.ovhUpgradable,
              ...(world.pendingUpgradeVersion
                ? { pendingUpgradeVersion: world.pendingUpgradeVersion }
                : {}),
              summary: {
                hardware: {
                  cpus: 12,
                  cpuModel: "Intel(R) Core(TM) i7-8850H CPU @ 2.60GHz",
                  memoryTotal: 33285996544,
                },
                load: {
                  at: "2026-12-13T10:00:00.000Z",
                  cpu: 62,
                  cpuFrom: "percent",
                  memory: 48,
                  disk: 86,
                },
                jobs: {
                  width: { write: 1, read: 3, chat: 1 },
                  running: { write: 1, read: 0, chat: 0 },
                  queued: 2,
                  memoryMax: "85%",
                },
                health: { state: "healthy", checks: [] },
                lends: [
                  {
                    id: 7,
                    slug: "acme",
                    title: "Acme",
                    home: true,
                  },
                ],
                version: "behind",
                hostname: "ns3001.example.app",
                os: "Ubuntu 24.04.1 LTS",
                agents: ["claude"],
              },
            }),
            machine({
              id: "00000000-0000-4000-8000-0000000000d1",
              slug: "studio",
              label: "Office Mac",
              projectIds: [7, 9],
              version: "1.4.0-q5218",
              upgradable: false,
              platform: "darwin",
              arch: "arm64",
              modules: ["metrics", "runners"],
              ingress: "none",
              newRuns: "auto",
              summary: {
                hardware: {
                  cpus: 10,
                  cpuModel: "Apple M1 Pro",
                  memoryTotal: 17179869184,
                },
                load: {
                  at: "2026-12-13T10:00:00.000Z",
                  cpu: 31,
                  cpuFrom: "load",
                  memory: 71,
                  disk: 40,
                },
                jobs: {
                  width: { write: 1, read: 2, chat: 1 },
                  running: { write: 0, read: 0, chat: 1 },
                  queued: 0,
                },
                health: { state: "healthy", checks: [] },
                lends: [{ id: 9, slug: "shop", title: "Shop", home: false }],
                version: "custom",
                agents: ["claude", "antigravity"],
              },
            }),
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
              newRuns: "spare",
              can: world.lentCan ?? {
                update: false,
                delete: false,
                lend: false,
              },
              summary: {
                load: {
                  at: "2026-12-13T09:00:00.000Z",
                  cpu: 12,
                  cpuFrom: "percent",
                  memory: 30,
                },
                jobs: null,
                lends: [],
                health: world.boxHealth ?? {
                  state: "warn",
                  checks: [
                    {
                      check: "runners.claude",
                      module: "runners",
                      level: "warn",
                      line: "claude is not signed in",
                    },
                  ],
                },
              },
            }),
          ],
        };
      },
      // The side panel's reads (#Q5277), by machine.
      getMachine: async (request: { params: { machine: string } }) => {
        world.calls.push({ action: "getMachine", request });
        const appServer = request.params.machine.endsWith("a1");
        return {
          ...machine({ id: request.params.machine }),
          configSecretKeys: [],
          stats: [],
          events: [],
          commands: [],
          inventory: appServer
            ? {
                doctor: {
                  checks: [
                    {
                      check: "caddy.cert",
                      module: "apps",
                      level: "warn",
                      line: "the certificate of shop.example.app expires in 3 days",
                    },
                  ],
                },
                apps: {
                  list: [
                    {
                      key: "shop/prod",
                      name: "shop",
                      env: "prod",
                      state: "serving",
                    },
                    {
                      key: "crm/db",
                      name: "db",
                      env: "prod",
                      stack: "crm",
                      service: "db",
                      state: "restarting",
                    },
                  ],
                },
              }
            : {},
        };
      },
      listHostJobs: async (request: { params: { machineId: string } }) => {
        world.calls.push({ action: "listHostJobs", request });
        return {
          items: [
            {
              id: "00000000-0000-4000-8000-0000000000f1",
              kind: "agent",
              status: "failed",
              queuedAt: "2026-12-13T09:00:00.000Z",
              startedAt: "2026-12-13T09:00:00.000Z",
              endedAt: "2026-12-13T09:12:00.000Z",
              killedBy: "memory",
              project: { id: 7, title: "Acme", slug: "acme" },
              readable: true,
              prompt: "work-quest",
            },
            {
              id: "00000000-0000-4000-8000-0000000000f2",
              kind: "agent",
              status: "succeeded",
              queuedAt: "2026-12-13T08:00:00.000Z",
              project: { id: 9, title: "Shop" },
              readable: false,
            },
          ],
        };
      },
      listProjectJobs: async (request: { query: { machineId?: string } }) => {
        world.calls.push({ action: "listProjectJobs", request });
        return {
          items: [
            {
              id: "00000000-0000-4000-8000-0000000000f3",
              projectId: 7,
              machineId: "00000000-0000-4000-8000-0000000000b1",
              kind: "agent",
              status: "running",
              input: {},
              queuedAt: "2026-12-13T10:00:00.000Z",
              prompt: "review",
            },
            {
              id: "00000000-0000-4000-8000-0000000000f4",
              projectId: 7,
              machineId: "00000000-0000-4000-8000-0000000000a1",
              kind: "agent",
              status: "succeeded",
              input: {},
              queuedAt: "2026-12-13T07:00:00.000Z",
              prompt: "elsewhere",
            },
          ].filter((job) => job.machineId === request.query.machineId),
        };
      },
      // Where each machine's jobs get each agent's sign-in (#Q5288).
      listProjectAgentHosts: async () => ({
        items: [
          {
            id: "00000000-0000-4000-8000-0000000000a1",
            slug: "ovh-2",
            newRuns: "auto",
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
      setMachineNewRuns: record("setMachineNewRuns", {}),
      upgradeMachine: record("upgradeMachine", {
        commandId: "00000000-0000-4000-8000-0000000000c1",
        version: "1.4.0",
      }),
      patchMachineConfig: record("patchMachineConfig", { revision: 3 }),
      // The server refuses to take a machine back from a project with a job
      // running there (#Q5276): the page shows its reason, unchanged.
      unlendMachine: async (request: { params: { machine: string } }) => {
        world.calls.push({ action: "unlendMachine", request });
        if (request.params.machine.endsWith("a1")) {
          throw new Error("ovh-2 runs a job of that project: wait for it");
        }
        return { ok: true };
      },
      createMachine: record("createMachine", {
        machine: machine({ slug: "new-one", enrolled: false }),
        enrolmentToken: "mch_enr_secret",
        enrolmentExpiresAt: "2026-12-13T11:00:00.000Z",
      }),
      listBorrowableMachines: async () => ({
        items: world.borrowable,
      }),
      lendMachine: record("lendMachine", machine({ slug: "paris-edge" })),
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
    localStorage.clear();
    runWorld.fill = false;
    runWorld.clicks = 0;
    runWorld.text = "";
    vi.restoreAllMocks();
    world.calls = [];
    world.lentCan = undefined;
    world.borrowable = [
      {
        id: "00000000-0000-4000-8000-0000000000e1",
        slug: "paris-edge",
        label: "Paris primary",
        homeProjectId: 9,
        homeProjectSlug: "infra",
        homeProjectTitle: "Infra",
        online: true,
        enrolled: true,
        version: "1.4.0",
        platform: "linux",
        arch: "x64",
        modules: ["apps", "runners"],
        hardware: {
          cpus: 8,
          memoryTotal: 17179869184,
        },
      },
      {
        id: "00000000-0000-4000-8000-0000000000e2",
        slug: "berlin-worker",
        homeProjectId: 11,
        homeProjectSlug: "ops",
        homeProjectTitle: "Ops",
        online: false,
        enrolled: true,
        platform: "linux",
        arch: "arm64",
        modules: ["metrics"],
      },
    ];
    world.boxHealth = undefined;
    world.pendingUpgradeVersion = undefined;
    world.machines = undefined;
    world.listMachinesCount = 0;
    world.waiting = 0;
    world.ovhVersion = "1.3.0";
    world.ovhUpgradable = true;
    await alepha?.stop();
    alepha = undefined;
  });

  const show = async (
    lang: "en" | "fr" = "en",
    query?: Record<string, string>,
    permissions?: string[],
  ) => {
    alepha = Alepha.create()
      .with(AlephaLogger)
      .with(AlephaDateTime)
      .with({ provide: LinkProvider, use: FakeLinkProvider })
      .with(AlephaReact)
      .with(PublicUrl)
      .with(AlephaReactRouter)
      .with(AlephaReactI18n)
      .with(I18n);
    alepha.inject(Routes);
    if (runWorld.fill) {
      alepha.inject(AgentTextRunSlot).fill({ Dialog: FakeRunDialog });
    }
    await alepha.start();
    await alepha.inject(I18nProvider).setLang(lang);
    // A filter persisted by the test before must not narrow this one.
    localStorage.clear();
    if (query) {
      const state = alepha.store.get("alepha.react.router.state" as never);
      alepha.store.set(
        "alepha.react.router.state" as never,
        {
          ...(state as object),
          query,
        } as never,
      );
    }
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
          <Toaster />
          <ProjectSettingsMachinesPage />
        </DialogProvider>
      </AlephaContext.Provider>,
    );
    await waitFor(() => {
      if (!document.querySelector("tbody tr td")) {
        throw new Error("the machines are not drawn yet");
      }
    });
  };

  const rowOf = (name: string) =>
    [...document.querySelectorAll("tbody tr")].find((row) =>
      row.textContent?.includes(name),
    ) as HTMLElement;

  it("tells the latest channel, an automatic pending upgrade and a skipped version apart (#Q6581)", async ({
    expect,
  }) => {
    const base = {
      home: true,
      can: { update: true, delete: true, lend: true },
    };
    world.machines = [
      machine({
        ...base,
        version: "1.8.1-latest.9",
        upgradable: true,
        upgradeAuto: true,
        upgradeChannel: "latest",
        pendingUpgradeVersion: "1.8.1-latest.42",
        pendingUpgradeAuto: true,
        summary: {
          hardware: null,
          load: null,
          jobs: null,
          health: { state: "healthy", checks: [] },
          lends: [],
          version: "behind",
          agents: [],
        },
      }),
      machine({
        ...base,
        id: "00000000-0000-4000-8000-0000000000d1",
        slug: "studio",
        version: "1.7.0",
        upgradable: true,
        upgradeAuto: true,
        upgradeChannel: "stable",
        upgradeSkipped: {
          version: "1.8.0",
          reason: "rolled-back",
          at: "2026-12-30T10:00:00.000Z",
        },
      }),
    ];
    try {
      await show();
      const latest = within(rowOf("ovh-2"));
      expect(latest.getByTestId("machine-channel-latest")).toBeTruthy();
      expect(
        latest.getByTestId("machine-upgrade-pending-auto").textContent,
      ).toBe("Automatic upgrade pending");
      expect(latest.queryByTestId("machine-upgrade-pending")).toBeNull();
      expect(
        latest.getByTestId("machine-version").getAttribute("data-state"),
      ).toBe("behind");
      const stable = within(rowOf("studio"));
      expect(stable.queryByTestId("machine-channel-latest")).toBeNull();
      expect(stable.getByTestId("machine-upgrade-skipped").textContent).toBe(
        "Skips 1.8.0",
      );
    } finally {
      world.machines = undefined;
    }
  });

  it("draws state, version, upgrade, modules and ingress per machine", async ({
    expect,
  }) => {
    await show();
    const mine = rowOf("ovh-2").textContent ?? "";
    expect(mine).toContain("Online");
    expect(mine).toContain("1.3.0");
    // Upgradable indicator is compact inline with full version in its label/tooltip (#Q5525).
    expect(
      within(rowOf("ovh-2"))
        .getByTestId("machine-upgradable")
        .getAttribute("aria-label"),
    ).toBe("1.4.0 available");
    // Modules render as compact icon-only chips with aria-label & tooltip (#Q5525).
    expect(
      within(rowOf("ovh-2"))
        .getByTestId("machine-module-metrics")
        .getAttribute("aria-label"),
    ).toBe("metrics");
    expect(
      within(rowOf("ovh-2"))
        .getByTestId("machine-module-ingress")
        .getAttribute("aria-label"),
    ).toBe("ingress caddy");
    const lent = rowOf("box").textContent ?? "";
    expect(lent).toContain("Offline");
    expect(lent).toContain("Lent by infra");
    expect(
      within(rowOf("box")).queryByTestId("machine-module-ingress"),
    ).toBeNull();
    // Each row opens the machine's console (#Q5091).
    expect(
      within(rowOf("ovh-2")).getByRole("link", { name: "ovh-2" }),
    ).toHaveProperty("pathname", "/acme/machines/ovh-2");
  });

  it("stacks a machine's Display name beneath its slug, and omits it when unset (#Q5269, #Q5525)", async ({
    expect,
  }) => {
    await show();
    const studio = within(rowOf("studio"));
    const slug = studio.getByTestId("machine-slug");
    const label = studio.getByTestId("machine-label");
    expect(slug.textContent).toBe("studio");
    expect(label.textContent).toBe("Office Mac");
    // Stacked under the slug row inside a flex-col wrapper.
    expect(label.parentElement?.className).toContain("flex-col");
    expect(within(rowOf("ovh-2")).queryByTestId("machine-label")).toBeNull();
  });

  it("colours each compact module icon chip and names it with doctor health in its tooltip (#Q5274, #Q5525)", async ({
    expect,
  }) => {
    await show();
    const metrics = within(rowOf("ovh-2")).getByTestId(
      "machine-module-metrics",
    );
    expect(metrics.dataset.health).toBe("healthy");
    expect(metrics.textContent).toBe("");
    expect(
      within(rowOf("ovh-2")).getByTestId("machine-module-ingress").textContent,
    ).toBe("");
    const runners = within(rowOf("box")).getByTestId("machine-module-runners");
    expect(runners.dataset.health).toBe("unhealthy");
    expect(runners.dataset.severity).toBe("warn");
    expect(runners.className).toContain("text-warning-text");
    expect(runners.className).not.toContain("text-muted-foreground");
    fireEvent.mouseEnter(runners);
    fireEvent.focus(runners);
    await waitFor(() => {
      expect(document.body.textContent).toContain("runners");
      expect(document.body.textContent).toContain("claude is not signed in");
    });
  });

  it("shows an alert indicator and hover details for both module and non-module doctor checks (#Q5674)", async ({
    expect,
  }) => {
    world.boxHealth = {
      state: "fail",
      checks: [
        {
          check: "runners.claude",
          module: "runners",
          level: "warn",
          line: "claude is not signed in",
        },
        {
          check: "backups.stale",
          module: "backups",
          level: "fail",
          line: "last backup is 48 hours old",
        },
        {
          check: "core.disk",
          module: "core",
          level: "warn",
          line: "root filesystem is 91% full",
        },
      ],
    };
    await show();
    expect(within(rowOf("ovh-2")).queryByTestId("machine-alerts")).toBeNull();
    expect(within(rowOf("studio")).queryByTestId("machine-alerts")).toBeNull();

    const badge = within(rowOf("box")).getByTestId("machine-alerts");
    expect(badge.textContent).toBe("3");
    expect(badge.dataset.severity).toBe("fail");
    expect(badge.className).toContain("text-danger-text");

    fireEvent.mouseEnter(badge);
    fireEvent.focus(badge);
    const popover = await screen.findByTestId("machine-alerts-popover");
    const items = within(popover).getAllByTestId("machine-alert-item");
    expect(items).toHaveLength(3);
    expect(popover.textContent).toContain("runners");
    expect(popover.textContent).toContain("claude is not signed in");
    expect(popover.textContent).toContain("backups");
    expect(popover.textContent).toContain("Error");
    expect(popover.textContent).toContain("last backup is 48 hours old");
    expect(popover.textContent).toContain("core");
    expect(popover.textContent).toContain("Warning");
    expect(popover.textContent).toContain("root filesystem is 91% full");
    // Agents OFF by default -> no Fix with Lore button.
    expect(
      within(popover).queryByTestId("machine-alerts-fix-with-lore"),
    ).toBeNull();
  });

  it("shows Fix with Lore inside the Alerts popover when Agents are enabled without navigating the row (#Q5717)", async ({
    expect,
  }) => {
    world.boxHealth = {
      state: "fail",
      checks: [
        {
          check: "runners.claude",
          module: "runners",
          level: "warn",
          line: "claude is not signed in",
        },
        {
          check: "backups.stale",
          module: "backups",
          level: "fail",
          line: "last backup is 48 hours old",
        },
      ],
    };
    await show();
    const router = alepha!.inject(ReactRouter);
    const initialPath = router.pathname;

    alepha!.store.set(assistantAskAtom, { available: true, busy: true });
    const badge = within(rowOf("box")).getByTestId("machine-alerts");
    fireEvent.mouseEnter(badge);
    fireEvent.focus(badge);
    const popover = await screen.findByTestId("machine-alerts-popover");
    const busyBtn = within(popover).getByTestId("machine-alerts-fix-with-lore");
    expect(busyBtn.hasAttribute("disabled")).toBe(true);

    alepha!.store.set(assistantAskAtom, { available: true, busy: false });
    await waitFor(() =>
      expect(
        within(popover)
          .getByTestId("machine-alerts-fix-with-lore")
          .hasAttribute("disabled"),
      ).toBe(false),
    );
    const fixBtn = within(popover).getByTestId("machine-alerts-fix-with-lore");
    fireEvent.click(fixBtn);

    const request = alepha!.store.get(assistantAskAtom).request;
    expect(request?.id).toBeTruthy();
    expect(request?.message).toContain("`box`");
    expect(request?.message).toContain(
      "- [warn] (runners) claude is not signed in",
    );
    expect(request?.message).toContain(
      "- [fail] (backups) last backup is 48 hours old",
    );
    // Row click propagation was stopped so the table did not navigate away.
    expect(router.pathname).toBe(initialPath);
  });

  it("copies the alerts' prompt and runs it from the Alerts popover, without navigating the row (#Q5854)", async ({
    expect,
  }) => {
    world.boxHealth = {
      state: "fail",
      checks: [
        {
          check: "backups.stale",
          module: "backups",
          level: "fail",
          line: "last backup is 48 hours old",
        },
      ],
    };
    const writeText = vi.fn(async (_text: string) => {});
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });
    runWorld.fill = true;
    await show();
    const router = alepha!.inject(ReactRouter);
    const initialPath = router.pathname;

    const badge = within(rowOf("box")).getByTestId("machine-alerts");
    fireEvent.mouseEnter(badge);
    fireEvent.focus(badge);
    const popover = await screen.findByTestId("machine-alerts-popover");

    fireEvent.click(within(popover).getByTestId("machine-alerts-fix-copy"));
    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
    expect(writeText.mock.calls[0][0]).toContain(
      "- [fail] (backups) last backup is 48 hours old",
    );
    expect(await screen.findByText("Prompt copied")).toBeTruthy();

    fireEvent.click(within(popover).getByTestId("machine-alerts-fix-run"));
    await screen.findByTestId("fake-agent-run-dialog");
    expect(runWorld.text).toContain("`box`");
    // A click in the dialog (picking a host) stays in it: the row under the
    // popover does not open the machine's page.
    fireEvent.click(screen.getByTestId("fake-run-host"));
    expect(runWorld.clicks).toBe(1);
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(router.pathname).toBe(initialPath);
    expect(screen.getByTestId("fake-agent-run-dialog")).toBeTruthy();
  });

  it("sums each machine up compactly inline with details on hover: capacity, load, jobs, lends and version (#Q5273, #Q5525)", async ({
    expect,
  }) => {
    await show();
    const busy = within(rowOf("ovh-2"));
    expect(busy.getByTestId("machine-capacity").textContent).toBe(
      "12c · 31 GB",
    );
    // Compact single-line load summary inline (CPU · Mem · Disk, #Q5525).
    const busyLoad = busy.getByTestId("machine-load");
    expect(busyLoad.textContent).toBe("62%·48%·86%");
    expect(busyLoad.getAttribute("aria-label")).toBe(
      "CPU 62%, Mem 48%, Disk 86%",
    );
    // Hovering opens the HoverCard with the full CPU/Mem/Disk bars and 24h section.
    fireEvent.mouseEnter(busyLoad);
    fireEvent.focus(busyLoad);
    await waitFor(() => {
      const card = screen.getByTestId("machine-load-card");
      expect(card.textContent).toContain("CPU");
      expect(card.textContent).toContain("62%");
      expect(card.textContent).toContain("Mem");
      expect(card.textContent).toContain("48%");
      expect(card.textContent).toContain("Disk");
      expect(card.textContent).toContain("86%");
      expect(card.textContent).toContain("CPU, last 24 hours");
    });
    fireEvent.mouseLeave(busyLoad);
    // Compact jobs total + queued count inline, with per-lane details in tooltip.
    const busyJobs = busy.getByTestId("machine-jobs");
    expect(busyJobs.textContent).toBe("1/5+2");
    expect(busyJobs.dataset.busy).toBe("true");
    expect(busy.getByTestId("machine-queued").textContent).toBe("+2");
    fireEvent.mouseEnter(busyJobs);
    fireEvent.focus(busyJobs);
    await waitFor(() => {
      expect(document.body.textContent).toContain("1/1 (Busy)");
      expect(document.body.textContent).toContain("2 queued");
    });
    // One bar per slot, by lane, the busy one coloured (#Q6754).
    const slots = busy.getByTestId("machine-slots");
    expect(slots.getAttribute("aria-hidden")).toBe("true");
    expect(
      [...slots.querySelectorAll("[data-lane]")].map((lane) => [
        lane.getAttribute("data-lane"),
        lane.children.length,
        lane.querySelectorAll("[data-busy]").length,
      ]),
    ).toEqual([
      ["write", 1, 1],
      ["read", 3, 0],
      ["chat", 1, 0],
    ]);
    expect(busy.getByTestId("machine-version").dataset.state).toBe("behind");

    const mac = within(rowOf("studio"));
    expect(mac.getByTestId("machine-capacity").textContent).toBe("10c · 16 GB");
    // macOS reports no CPU percent: aria-label and HoverCard label it Load.
    expect(mac.getByTestId("machine-load").textContent).toBe("31%·71%·40%");
    expect(mac.getByTestId("machine-load").getAttribute("aria-label")).toBe(
      "Load 31%, Mem 71%, Disk 40%",
    );
    expect(mac.getByTestId("machine-jobs").dataset.busy).toBeUndefined();
    expect(mac.getByTestId("machine-version").dataset.state).toBe("custom");

    // Offline: its last reading, greyed, keeping offline marker.
    expect(
      within(rowOf("box")).getByTestId("machine-load").dataset.offline,
    ).toBe("true");
    // Platform and Memory cap start hidden.
    expect(screen.queryByTestId("machine-memory-max")).toBeNull();
    expect(screen.queryByText("macOS")).toBeNull();
  });

  it("shows each job-running machine's New runs, and sets it from the list (#Q6754)", async ({
    expect,
  }) => {
    await show();
    // A machine that runs no job shows nothing there.
    expect(within(rowOf("ovh-2")).queryByTestId("machine-new-runs")).toBeNull();
    expect(
      within(rowOf("box")).getByTestId("machine-new-runs").dataset.value,
    ).toBe("spare");
    expect(screen.queryByText("Default")).toBeNull();
    expect(screen.queryByText("Make default")).toBeNull();

    fireEvent.click(screen.getByLabelText("New runs of studio"));
    expect(await screen.findByText("When Auto is full")).toBeTruthy();
    fireEvent.click(await screen.findByText("By name"));
    await waitFor(() => {
      expect(
        world.calls.find((it) => it.action === "setMachineNewRuns")?.request,
      ).toEqual({
        params: {
          projectId: 7,
          machine: "00000000-0000-4000-8000-0000000000d1",
        },
        body: { newRuns: "named" },
      });
    });
  });

  it("reads New runs without a menu for a member without machine:update (#Q6754)", async ({
    expect,
  }) => {
    await show("en", undefined, ["machine:read"]);
    const cell = within(rowOf("studio")).getByTestId("machine-new-runs");
    expect(cell.textContent).toBe("Auto");
    expect(within(cell).queryByRole("combobox")).toBeNull();
  });

  it("counts the agent jobs waiting for a machine in the toolbar, and nothing at zero (#Q6754)", async ({
    expect,
  }) => {
    await show();
    expect(screen.queryByTestId("machines-waiting")).toBeNull();
    cleanup();
    await alepha?.stop();
    world.waiting = 4;
    await show();
    expect(screen.getByTestId("machines-waiting").textContent).toBe(
      "4 waiting",
    );
  });

  it("narrows the list by preset, each with its count (#Q5275)", async ({
    expect,
  }) => {
    await show();
    const slugs = () =>
      screen.queryAllByTestId("machine-slug").map((it) => it.textContent);
    const preset = (key: string) =>
      document.querySelector(`[data-preset="${key}"]`) as HTMLElement;
    const expected: Record<string, string[]> = {
      online: ["ovh-2", "studio"],
      offline: ["box"],
      busy: ["ovh-2"],
      upgrade: ["ovh-2"],
      warnings: ["box"],
    };
    for (const [key, machines] of Object.entries(expected)) {
      expect(preset(key).textContent).toContain(String(machines.length));
      fireEvent.click(preset(key));
      await waitFor(() => {
        expect(slugs().toSorted()).toEqual(machines);
      });
    }
  });

  it("opens seeded by a link, and searches the hostname (#Q5275)", async ({
    expect,
  }) => {
    // What a queued job links to: the Agent hosts with its agent.
    await show("en", { module: "runners", agent: "antigravity" });
    await waitFor(() => {
      expect(
        screen.queryAllByTestId("machine-slug").map((it) => it.textContent),
      ).toEqual(["studio"]);
    });
    cleanup();
    await alepha?.stop();
    await show("en", { search: "ns3001" });
    await waitFor(() => {
      expect(
        screen.queryAllByTestId("machine-slug").map((it) => it.textContent),
      ).toEqual(["ovh-2"]);
    });
  });

  describe("row navigation (#Q5673)", () => {
    const actions = () => world.calls.map((it) => it.action);

    it("navigates directly to the machine page on row click without opening a drawer", async ({
      expect,
    }) => {
      await show();
      const router = alepha!.inject(ReactRouter);
      const cell = screen
        .getAllByTestId("machine-slug")
        .find((it) => it.textContent === "ovh-2")!;
      fireEvent.click(cell.closest("tr")!.querySelector("td:nth-child(2)")!);
      await waitFor(() => {
        expect(router.state.url.pathname).toBe("/acme/machines/ovh-2");
      });
      expect(screen.queryByTestId("machine-panel")).toBeNull();
      expect(actions()).not.toContain("getMachine");
    });

    it("navigates on a borrowed machine row click too without fetching panel data", async ({
      expect,
    }) => {
      await show();
      const router = alepha!.inject(ReactRouter);
      const cell = screen
        .getAllByTestId("machine-slug")
        .find((it) => it.textContent === "box")!;
      fireEvent.click(cell.closest("tr")!.querySelector("td:nth-child(2)")!);
      await waitFor(() => {
        expect(router.state.url.pathname).toBe("/acme/machines/box");
      });
      expect(screen.queryByTestId("machine-panel")).toBeNull();
      expect(actions()).not.toContain("listHostJobs");
    });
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
    // One another machine has is hollow here, one no machine has (Codex) is
    // not shown (#Q6757), and Claude's needed sign-in does not warn.
    expect(agentsOf("box")).toEqual({
      claude: "needed",
      copilot: "missing",
      antigravity: "missing",
    });
    expect(
      within(rowOf("box")).queryAllByTestId("machine-agent-warning"),
    ).toHaveLength(0);
  });

  it("keeps an agent's hollow mark when a filter hides the machine that has it (#Q6757)", async ({
    expect,
  }) => {
    await show("en", { search: "box" });
    await waitFor(() => {
      expect(rowOf("ovh-2")).toBeUndefined();
      expect(
        within(rowOf("box"))
          .getAllByTestId("machine-agent")
          .map((it) => [it.dataset.agent, it.dataset.state]),
      ).toEqual([
        ["claude", "needed"],
        ["copilot", "missing"],
        ["antigravity", "missing"],
      ]);
    });
  });

  it("shows each machine's system beside its name, from its inventory, else its platform (#Q6745)", async ({
    expect,
  }) => {
    await show();
    const logoOf = (name: string) =>
      within(rowOf(name)).queryByTestId("machine-system-logo")?.dataset.system;
    expect(logoOf("ovh-2")).toBe("ubuntu");
    expect(
      within(rowOf("ovh-2")).getByRole("img", { name: "Ubuntu 24.04.1 LTS" }),
    ).toBeTruthy();
    // No inventory names its system: its platform does.
    expect(logoOf("studio")).toBe("macos");
    expect(
      within(rowOf("studio")).getByRole("img", { name: "macOS" }),
    ).toBeTruthy();
    // Neither: no logo.
    expect(logoOf("box")).toBeUndefined();
  });

  it("enrols a machine and shows its install command once", async ({
    expect,
  }) => {
    await show();
    fireEvent.click(screen.getByRole("button", { name: "Add a machine" }));
    const input = await screen.findByPlaceholderText("ovh-2");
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

  describe("bulk actions (#Q5276)", () => {
    const select = (...slugs: string[]) => {
      for (const slug of slugs) {
        fireEvent.click(within(rowOf(slug)).getByRole("checkbox"));
      }
    };
    const bulkButton = (name: string) => screen.getByRole("button", { name });

    it("upgrades the machines it fits and names the rest", async ({
      expect,
    }) => {
      await show();
      expect(screen.queryByRole("button", { name: "Upgrade all" })).toBeNull();
      select("ovh-2", "studio");
      fireEvent.click(bulkButton("Upgrade 1"));
      const confirm = await screen.findByRole("alertdialog");
      expect(confirm.textContent).toContain("Touches ovh-2.");
      expect(confirm.textContent).toContain("Left out: studio.");
      fireEvent.click(within(confirm).getByRole("button", { name: "Go" }));
      await waitFor(() => {
        expect(world.calls).toEqual([
          {
            action: "upgradeMachine",
            request: {
              params: {
                projectId: 7,
                machine: "00000000-0000-4000-8000-0000000000a1",
              },
              body: {},
            },
          },
        ]);
      });
    });

    it("reports a refused unlend with the server's reason, the rest done", async ({
      expect,
    }) => {
      await show();
      select("ovh-2", "studio");
      fireEvent.click(bulkButton("Unlend from"));
      fireEvent.click(await screen.findByRole("menuitem", { name: "Shop" }));
      const confirm = await screen.findByRole("alertdialog");
      expect(confirm.textContent).toContain("Touches ovh-2, studio.");
      fireEvent.click(within(confirm).getByRole("button", { name: "Go" }));
      await waitFor(() => {
        const report = screen.getByRole("alertdialog");
        expect(report.textContent).toContain("Done on 1 of 2 machines");
        expect(report.textContent).toContain(
          "ovh-2: ovh-2 runs a job of that project: wait for it",
        );
        expect(report.textContent).toContain("studio: done");
      });
      expect(world.calls.map((it) => it.action)).toEqual([
        "unlendMachine",
        "unlendMachine",
      ]);
    });

    it("sends no memory cap Bay would refuse", async ({ expect }) => {
      await show();
      select("studio");
      fireEvent.click(bulkButton("Lanes and memory cap 1"));
      const form = await screen.findByTestId("machine-bulk-config");
      fireEvent.change(within(form).getByLabelText("Memory cap per job"), {
        target: { value: "10M" },
      });
      fireEvent.click(within(form).getByTestId("machine-bulk-config-submit"));
      await waitFor(() => {
        expect(form.textContent).toContain("off, 50%, 16G or 512M");
      });
      expect(world.calls).toEqual([]);
    });

    it("patches only the lanes and memory cap filled in", async ({
      expect,
    }) => {
      world.machines = [
        machine({
          id: "00000000-0000-4000-8000-0000000000d1",
          slug: "studio",
          projectIds: [7, 9],
          upgradable: false,
          can: { update: true, delete: true, lend: true },
        }),
        machine({
          id: "00000000-0000-4000-8000-0000000000d2",
          slug: "lend-only",
          projectIds: [7],
          upgradable: false,
          can: { update: false, delete: false, lend: true },
        }),
      ];
      await show();
      select("studio", "lend-only");
      fireEvent.click(bulkButton("Lanes and memory cap 1"));
      const form = await screen.findByTestId("machine-bulk-config");
      expect(form.textContent).toContain("Left out: lend-only.");
      fireEvent.change(within(form).getByLabelText("Write"), {
        target: { value: "2" },
      });
      fireEvent.change(within(form).getByLabelText("Memory cap per job"), {
        target: { value: "85%" },
      });
      fireEvent.click(within(form).getByTestId("machine-bulk-config-submit"));
      await waitFor(() => {
        expect(world.calls).toEqual([
          {
            action: "patchMachineConfig",
            request: {
              params: {
                projectId: 7,
                machine: "00000000-0000-4000-8000-0000000000d1",
              },
              body: {
                set: {
                  "runners:concurrency:write": 2,
                  "runners:memoryMax": "85%",
                },
              },
            },
          },
        ]);
      });
    });

    it("hides the checkbox column when every machine is borrowed (#Q5723)", async ({
      expect,
    }) => {
      world.machines = [
        machine({
          id: "00000000-0000-4000-8000-0000000000b1",
          slug: "borrowed-1",
          home: false,
          homeProjectSlug: "infra",
          can: { update: false, delete: false, lend: false },
        }),
        machine({
          id: "00000000-0000-4000-8000-0000000000b2",
          slug: "borrowed-2",
          home: false,
          homeProjectSlug: "ops",
          can: { update: true, delete: true, lend: true },
        }),
      ];
      await show();
      expect(screen.queryAllByRole("checkbox")).toHaveLength(0);
    });

    it("hides the checkbox column when the member has no bulk permissions on any home machine (#Q5723)", async ({
      expect,
    }) => {
      world.machines = [
        machine({
          id: "00000000-0000-4000-8000-0000000000a1",
          slug: "readonly-home",
          home: true,
          can: { update: false, delete: false, lend: false },
        }),
      ];
      await show();
      expect(screen.queryAllByRole("checkbox")).toHaveLength(0);
    });

    it("disables checkboxes on borrowed rows in a mixed table and skips them on select-all (#Q5723)", async ({
      expect,
    }) => {
      await show();
      const selectAll = screen.getByRole("checkbox", {
        name: "Select all rows",
      });
      const ovhCheckbox = within(rowOf("ovh-2")).getByRole("checkbox");
      const studioCheckbox = within(rowOf("studio")).getByRole("checkbox");
      const boxCheckbox = within(rowOf("box")).getByRole("checkbox");

      expect(ovhCheckbox.getAttribute("aria-disabled")).toBeNull();
      expect(studioCheckbox.getAttribute("aria-disabled")).toBeNull();
      expect(boxCheckbox.getAttribute("aria-disabled")).toBe("true");

      // Clicking the borrowed row's checkbox does not select it or open a dead bar.
      fireEvent.click(boxCheckbox);
      expect(screen.queryByText(/selected/)).toBeNull();

      // Select-all picks only the two home machines and skips borrowed `box`.
      fireEvent.click(selectAll);
      expect(screen.getByText("2 selected")).toBeTruthy();
      expect(selectAll.getAttribute("aria-checked")).toBe("true");
      expect(ovhCheckbox.getAttribute("aria-checked")).toBe("true");
      expect(studioCheckbox.getAttribute("aria-checked")).toBe("true");
      expect(boxCheckbox.getAttribute("aria-checked")).toBe("false");

      // Clearing selection and filtering to only borrowed rows disables select-all.
      fireEvent.click(selectAll);
      expect(screen.queryByText(/selected/)).toBeNull();
      const offlinePreset = document.querySelector(
        '[data-preset="offline"]',
      ) as HTMLElement;
      fireEvent.click(offlinePreset);
      await waitFor(() => {
        expect(screen.queryAllByTestId("machine-slug")).toHaveLength(1);
      });
      expect(
        screen
          .getByRole("checkbox", { name: "Select all rows" })
          .getAttribute("aria-disabled"),
      ).toBe("true");
    });
  });

  it("offers Detach instead of Delete or Re-enrol on a lent machine (#Q5526)", async ({
    expect,
  }) => {
    // Even if a lent machine ever arrived with truthy `can` flags, `home: false`
    // must still keep home-only destructive actions hidden in rowActions.
    world.lentCan = { update: true, delete: true, lend: true };

    await show();
    const boxRow = rowOf("box");
    const menuTrigger = within(boxRow).getByRole("button", {
      name: /actions/i,
    });
    fireEvent.click(menuTrigger);

    const detachItem = await screen.findByRole("menuitem", { name: "Detach" });
    expect(screen.queryByRole("menuitem", { name: "Delete" })).toBeNull();
    expect(
      screen.queryByRole("menuitem", { name: "New enrolment token" }),
    ).toBeNull();
    expect(screen.queryByRole("menuitem", { name: /Upgrade/i })).toBeNull();

    fireEvent.click(detachItem);
    const confirm = await screen.findByRole("alertdialog");
    expect(confirm.textContent).toContain("Detach box?");
    expect(confirm.textContent).toContain("infra");
    fireEvent.click(within(confirm).getByRole("button", { name: "Detach" }));

    await waitFor(() => {
      expect(world.calls).toEqual([
        {
          action: "unlendMachine",
          request: {
            params: {
              projectId: 7,
              machine: "00000000-0000-4000-8000-0000000000b1",
              otherProjectId: 7,
            },
          },
        },
      ]);
    });
  });

  it("speaks French", async ({ expect }) => {
    await show("fr");
    expect(rowOf("ovh-2").textContent).toContain("En ligne");
    expect(rowOf("box").textContent).toContain("Prêtée par infra");
  });

  describe("Add a machine two-choice dialog (#Q5656)", () => {
    it("borrows a machine from another project via Control select with rich details", async ({
      expect,
    }) => {
      await show();
      fireEvent.click(screen.getByRole("button", { name: "Add a machine" }));
      await screen.findByTestId("machine-add-dialog");

      const borrowChoice = screen.getByTestId("machine-add-choice-borrow");
      fireEvent.click(borrowChoice);
      expect(borrowChoice.getAttribute("aria-checked")).toBe("true");

      // Open the Control select dropdown and verify rich metadata is shown.
      const trigger = await screen.findByRole("combobox");
      fireEvent.click(trigger);

      const option = await screen.findByRole("option", {
        name: /paris-edge/i,
      });
      expect(option.textContent).toContain("Paris primary");
      expect(option.textContent).toContain("Infra");
      expect(option.textContent).toContain("Online");
      expect(option.textContent).toContain("linux/x64");
      expect(option.textContent).toContain("apps, runners");

      fireEvent.click(option);
      const preview = await screen.findByTestId("machine-borrow-preview");
      expect(preview.textContent).toContain("paris-edge");
      expect(preview.textContent).toContain("Home: Infra");

      fireEvent.click(screen.getByTestId("choice-dialog-confirm"));
      await waitFor(() => {
        expect(world.calls).toContainEqual({
          action: "lendMachine",
          request: {
            params: {
              projectId: 9,
              machine: "00000000-0000-4000-8000-0000000000e1",
            },
            body: { projectId: 7 },
          },
        });
      });
    });

    it("shows an empty state when no borrowable machines exist", async ({
      expect,
    }) => {
      world.borrowable = [];
      await show();
      fireEvent.click(screen.getByRole("button", { name: "Add a machine" }));
      await screen.findByTestId("machine-add-dialog");
      fireEvent.click(screen.getByTestId("machine-add-choice-borrow"));

      expect(await screen.findByTestId("machine-borrow-empty")).toBeTruthy();
      expect(
        screen.getByTestId("choice-dialog-confirm").hasAttribute("disabled"),
      ).toBe(true);
    });

    it("gates toolbar button and choices on machine:create vs machine:lend", async ({
      expect,
    }) => {
      // Only machine:lend -> button enabled, Create disabled, Borrow active.
      await show("en", undefined, ["machine:read", "machine:lend"]);
      const addBtn = screen.getByRole("button", { name: "Add a machine" });
      expect(addBtn.getAttribute("aria-disabled")).not.toBe("true");
      fireEvent.click(addBtn);
      await screen.findByTestId("machine-add-dialog");
      expect(
        screen
          .getByTestId("machine-add-choice-create")
          .hasAttribute("disabled"),
      ).toBe(true);
      expect(
        screen
          .getByTestId("machine-add-choice-borrow")
          .getAttribute("aria-checked"),
      ).toBe("true");
    });

    it("disables Add a machine when neither machine:create nor machine:lend is granted", async ({
      expect,
    }) => {
      await show("en", undefined, ["machine:read"]);
      const addBtn = screen.getByRole("button", { name: "Add a machine" });
      expect(addBtn.getAttribute("aria-disabled")).toBe("true");
    });
  });

  it("shows an Upgrade pending badge on machines waiting for write jobs to drain (#Q5687)", async ({
    expect,
  }) => {
    world.pendingUpgradeVersion = "1.4.0";
    await show();
    const badge = screen.getByTestId("machine-upgrade-pending");
    expect(badge.textContent).toContain("Upgrade pending");
  });

  describe("Bay upgrade live refresh (#Q5724)", () => {
    it("shows an inline upgrading indicator, prevents re-triggering, polls until Bay reconnects, then stops", async ({
      expect,
    }) => {
      await show();
      const dateTime = alepha!.inject(DateTimeProvider);

      // Trigger single-row upgrade from the row menu.
      const menuTrigger = within(rowOf("ovh-2")).getByRole("button", {
        name: /actions/i,
      });
      fireEvent.click(menuTrigger);
      fireEvent.click(
        await screen.findByRole("menuitem", { name: "Upgrade to Bay 1.4.0" }),
      );

      // Immediately shows inline "Upgrading…" badge and hides the upgradable arrow.
      await waitFor(() => {
        expect(
          within(rowOf("ovh-2")).getByTestId("machine-upgrading"),
        ).toBeTruthy();
      });
      expect(
        within(rowOf("ovh-2")).queryByTestId("machine-upgradable"),
      ).toBeNull();

      // Row Upgrade action is disabled while upgrade is in progress.
      fireEvent.click(
        within(rowOf("ovh-2")).getByRole("button", { name: /actions/i }),
      );
      const upgradeItem = await screen.findByRole("menuitem", {
        name: "Upgrade to Bay 1.4.0",
      });
      expect(upgradeItem.getAttribute("aria-disabled")).toBe("true");
      fireEvent.keyDown(upgradeItem, { key: "Escape" });

      // Bulk Upgrade also excludes the already-upgrading machine.
      fireEvent.click(within(rowOf("ovh-2")).getByRole("checkbox"));
      const bulkBar = screen.getByText("1 selected").parentElement!;
      expect(
        within(bulkBar).queryByRole("button", { name: /Upgrade/ }),
      ).toBeNull();

      // While Bay is still on 1.3.0, polling runs on interval.
      const beforePoll = world.listMachinesCount;
      await act(async () => {
        await dateTime.travel([3, "seconds"]);
      });
      await waitFor(() => {
        expect(world.listMachinesCount).toBeGreaterThan(beforePoll);
      });
      expect(
        within(rowOf("ovh-2")).getByTestId("machine-upgrading"),
      ).toBeTruthy();

      // Once Bay reconnects on 1.4.0, the next poll updates the row and stops polling.
      world.ovhVersion = "1.4.0";
      world.ovhUpgradable = false;
      await act(async () => {
        await dateTime.travel([3, "seconds"]);
      });
      await waitFor(() => {
        expect(
          within(rowOf("ovh-2")).getByTestId("machine-version").textContent,
        ).toBe("1.4.0");
        expect(
          within(rowOf("ovh-2")).queryByTestId("machine-upgrading"),
        ).toBeNull();
      });

      const afterSettled = world.listMachinesCount;
      await act(async () => {
        await dateTime.travel([10, "seconds"]);
      });
      expect(world.listMachinesCount).toBe(afterSettled);
    });

    it("polls automatically while pendingUpgradeVersion is set, blocks re-triggering, and stops once settled", async ({
      expect,
    }) => {
      world.pendingUpgradeVersion = "1.4.0";
      await show();
      const dateTime = alepha!.inject(DateTimeProvider);

      expect(
        within(rowOf("ovh-2")).getByTestId("machine-upgrade-pending"),
      ).toBeTruthy();
      expect(
        within(rowOf("ovh-2")).queryByTestId("machine-upgradable"),
      ).toBeNull();

      // Row menu offers Cancel pending upgrade, not Upgrade again.
      fireEvent.click(
        within(rowOf("ovh-2")).getByRole("button", { name: /actions/i }),
      );
      expect(
        await screen.findByRole("menuitem", { name: "Cancel pending upgrade" }),
      ).toBeTruthy();
      expect(
        screen.queryByRole("menuitem", { name: "Upgrade to Bay 1.4.0" }),
      ).toBeNull();
      fireEvent.keyDown(document.body, { key: "Escape" });

      // Bulk Upgrade also skips machines with a pending upgrade.
      fireEvent.click(within(rowOf("ovh-2")).getByRole("checkbox"));
      const bulkBar = screen.getByText("1 selected").parentElement!;
      expect(
        within(bulkBar).queryByRole("button", { name: /Upgrade/ }),
      ).toBeNull();

      world.pendingUpgradeVersion = undefined;
      world.ovhVersion = "1.4.0";
      world.ovhUpgradable = false;

      await act(async () => {
        await dateTime.travel([3, "seconds"]);
      });
      await waitFor(() => {
        expect(
          within(rowOf("ovh-2")).getByTestId("machine-version").textContent,
        ).toBe("1.4.0");
        expect(
          within(rowOf("ovh-2")).queryByTestId("machine-upgrade-pending"),
        ).toBeNull();
      });

      const afterSettled = world.listMachinesCount;
      await act(async () => {
        await dateTime.travel([10, "seconds"]);
      });
      expect(world.listMachinesCount).toBe(afterSettled);
    });
  });
});
