import { DialogProvider, Toaster } from "@alepha/ui";
import {
  act,
  cleanup,
  fireEvent,
  render,
  waitFor,
  within,
} from "@testing-library/react";
import { Alepha } from "alepha";
import { AlephaDateTime, DateTimeProvider } from "alepha/datetime";
import { AlephaLogger } from "alepha/logger";
import { AlephaContext, AlephaReact, QueryCache } from "alepha/react";
import { AlephaReactI18n, I18nProvider } from "alepha/react/i18n";
import { $page, AlephaReactRouter, ReactRouter } from "alepha/react/router";
import { LinkProvider } from "alepha/server/links";
import { setupJsdomMocks } from "alepha/testing/react";
import { afterEach, beforeAll, describe, it } from "vitest";

import { projectFixture } from "../../../../testing/projectFixture.ts";
import { virtualClientFake } from "../../../../testing/virtualClientFake.ts";
import { currentProjectAtom } from "../../atoms/currentProjectAtom.ts";
import { machineUpgradesAtom } from "../../atoms/machineUpgradesAtom.ts";
import { userProjectsAtom } from "../../atoms/userProjectsAtom.ts";
import { I18n } from "../../services/I18n.ts";
import { MemberFeedHub } from "../../services/MemberFeedHub.ts";
import { PublicUrl } from "../../services/PublicUrl.ts";
import MachineApps from "./MachineApps.tsx";
import MachineCommands from "./MachineCommands.tsx";
import MachineLayout from "./MachineLayout.tsx";
import MachineMetrics from "./MachineMetrics.tsx";
import MachineOverview from "./MachineOverview.tsx";
import MachineRunners from "./MachineRunners.tsx";
import MachineSettings from "./MachineSettings.tsx";

const MACHINE = "00000000-0000-4000-8000-0000000000a1";

const world = {
  withRunners: true,
  online: true,
  version: "1.3.0",
  targetVersion: "1.4.0",
  upgradable: false,
  pendingUpgradeVersion: undefined as string | undefined,
  commands: [] as Array<Record<string, unknown>>,
  getMachineCount: 0,
  upgradeCalls: [] as unknown[],
};

class MachineRoutes {
  machine = $page({
    name: "machine",
    path: "/:projectSlug/machines/:machineSlug",
  });
  machineOverview = $page({
    name: "machineOverview",
    parent: this.machine,
    path: "/",
    component: MachineOverview,
  });
  machineApps = $page({
    name: "machineApps",
    parent: this.machine,
    path: "/apps",
    component: MachineApps,
  });
  machineMetrics = $page({
    name: "machineMetrics",
    parent: this.machine,
    path: "/metrics",
    component: MachineMetrics,
  });
  machineRunners = $page({
    name: "machineRunners",
    parent: this.machine,
    path: "/runners",
    component: MachineRunners,
  });
  machineCommands = $page({
    name: "machineCommands",
    parent: this.machine,
    path: "/commands",
    component: MachineCommands,
  });
  machineSettings = $page({
    name: "machineSettings",
    parent: this.machine,
    path: "/settings",
    component: MachineSettings,
  });
  projectSettingsMachines = $page({
    name: "projectSettingsMachines",
    path: "/:projectSlug/settings/machines",
    component: () => null,
  });
  projectJob = $page({
    name: "projectJob",
    path: "/:projectSlug/jobs/:jobId",
    component: () => null,
  });
}

class FakeLinkProvider extends LinkProvider {
  override client(): any {
    return virtualClientFake({
      getMachine: async (request: { params?: { machine?: string } }) => {
        world.getMachineCount += 1;
        const reqSlug = request?.params?.machine ?? "vps-1";
        if (reqSlug === "vps-2") {
          return {
            id: "00000000-0000-4000-8000-0000000000a2",
            slug: "vps-2",
            label: "VPS 2",
            online: true,
            home: true,
            homeProjectId: 7,
            homeProjectSlug: "acme",
            projectIds: [7],
            version: "1.4.0",
            targetVersion: "1.4.0",
            modules: ["apps", "metrics"],
            upgradable: false,
            configRevision: 1,
            configAckRevision: 1,
            can: { update: true, delete: true, lend: true },
            config: {},
            configSecretKeys: [],
            inventory: { apps: { list: [] } },
            inventoryAt: "2026-12-16T10:00:00.000Z",
            stats: [],
            events: [],
            commands: [],
          };
        }
        return {
          id: MACHINE,
          slug: "vps-1",
          label: "VPS 1",
          online: world.online,
          home: true,
          homeProjectId: 7,
          homeProjectSlug: "acme",
          projectIds: [7],
          version: world.version,
          targetVersion: world.targetVersion,
          modules: ["apps", "metrics", "runners"],
          upgradable: world.upgradable,
          ...(world.pendingUpgradeVersion
            ? { pendingUpgradeVersion: world.pendingUpgradeVersion }
            : {}),
          configRevision: 1,
          configAckRevision: 1,
          can: { update: true, delete: true, lend: true },
          config: {
            runners: {
              enabled: true,
              concurrency: { write: 1, read: 2, chat: 2 },
            },
          },
          configSecretKeys: [],
          inventory: world.withRunners
            ? {
                apps: { list: [] },
                runners: {
                  user: "bay",
                  asSelf: false,
                  running: [],
                  lanes: { write: 1, read: 2, chat: 2 },
                  tools: [{ name: "git", kind: "tool", found: true }],
                },
              }
            : { apps: { list: [] } },
          inventoryAt: "2026-12-16T10:00:00.000Z",
          stats: [],
          events: [],
          commands: world.commands,
        };
      },
      getMachineMetrics: async () => ({
        range: "24h",
        from: "2026-12-14T12:00:00.000Z",
        to: "2026-12-15T12:00:00.000Z",
        bucketSeconds: 600,
        points: [],
        summary: {},
        estimated: false,
      }),
      listHostJobs: async () => ({ items: [] }),
      listMachineCommands: async () => ({ items: [], total: 0 }),
      getMachineIngress: async () => ({ mode: "none", tunnelTokenSet: false }),
      listAccounts: async () => ({ items: [] }),
      upgradeMachine: async (request: { body?: { cancel?: boolean } }) => {
        world.upgradeCalls.push(request);
        if (request?.body?.cancel) {
          world.pendingUpgradeVersion = undefined;
          return { cancelled: true, version: "1.4.0" };
        }
        return {
          commandId: "00000000-0000-4000-8000-0000000000c9",
          version: world.targetVersion,
          pending: false,
        };
      },
    });
  }
}

/**
 * Scroll containers in the rendered machine console: every vertical scroll
 * surface (`overflow-y-auto` or `overflow-auto`), ignoring horizontal-only
 * strips. Each tab must expose exactly one, and it must be keyboard-focusable
 * (`tabIndex={0}`, WCAG 2.1.1).
 */
const verticalScrollContainers = (root: HTMLElement) =>
  Array.from(root.querySelectorAll<HTMLElement>("*")).filter((el) => {
    const classes = el.className;
    if (typeof classes !== "string") return false;
    const tokens = classes.split(/\s+/);
    return (
      tokens.includes("overflow-y-auto") || tokens.includes("overflow-auto")
    );
  });

/**
 * Scroll ownership across all 6 `MachineLayout` tabs (#Q5657): Settings,
 * Runners and Overview let `PlateLayout` scroll the body; Apps, Commands and
 * Metrics own their own bounded scroller. Every tab has exactly one
 * keyboard-focusable vertical scroll container (no clipping, no double bar).
 */
describe("MachineLayout", () => {
  beforeAll(() => {
    setupJsdomMocks();
  });

  let alepha: Alepha | undefined;

  afterEach(async () => {
    cleanup();
    world.withRunners = true;
    world.online = true;
    world.version = "1.3.0";
    world.targetVersion = "1.4.0";
    world.upgradable = false;
    world.pendingUpgradeVersion = undefined;
    world.commands = [];
    world.getMachineCount = 0;
    world.upgradeCalls = [];
    await alepha?.stop();
    alepha = undefined;
  });

  const mountAt = async (path: `/${string}`) => {
    alepha = Alepha.create()
      .with(AlephaLogger)
      .with(AlephaDateTime)
      .with({ provide: LinkProvider, use: FakeLinkProvider })
      .with(AlephaReact)
      .with(PublicUrl)
      .with(AlephaReactRouter)
      .with(AlephaReactI18n)
      .with(I18n)
      .with(MemberFeedHub);
    alepha.inject(MachineRoutes);
    await alepha.start();
    await alepha.inject(I18nProvider).setLang("en");
    alepha.store.set(
      currentProjectAtom,
      projectFixture({ id: 7, title: "Acme", slug: "acme" }),
    );
    alepha.store.set(userProjectsAtom, {
      projects: [],
      totalCount: 0,
      ownedCount: 0,
      maxProjects: 10,
      canCreate: true,
    });
    await alepha.inject(ReactRouter).push(path);
    return render(
      <AlephaContext.Provider value={alepha}>
        <DialogProvider>
          <Toaster />
          <MachineLayout />
        </DialogProvider>
      </AlephaContext.Provider>,
    );
  };

  it("gives every tab exactly one keyboard-focusable vertical scroll container", async ({
    expect,
  }) => {
    const cases: Array<{ path: `/${string}`; readyTestId: string }> = [
      { path: "/acme/machines/vps-1", readyTestId: "machine-overview" },
      { path: "/acme/machines/vps-1/apps", readyTestId: "machine-tabs" },
      {
        path: "/acme/machines/vps-1/metrics",
        readyTestId: "machine-metrics-strip",
      },
      {
        path: "/acme/machines/vps-1/runners",
        readyTestId: "machine-runners-header",
      },
      { path: "/acme/machines/vps-1/commands", readyTestId: "machine-tabs" },
      { path: "/acme/machines/vps-1/settings", readyTestId: "settings-body" },
    ];

    for (const entry of cases) {
      const view = await mountAt(entry.path);
      await within(view.container).findByTestId(entry.readyTestId);
      await waitFor(() => {
        const scrollers = verticalScrollContainers(view.container);
        expect(scrollers, entry.path).toHaveLength(1);
        expect(scrollers[0].getAttribute("tabindex"), entry.path).toBe("0");
      });
      cleanup();
      await alepha?.stop();
      alepha = undefined;
    }
  });

  it("says its status and version at the end of the tab bar, with no title band (#Q6821)", async ({
    expect,
  }) => {
    for (const [online, status] of [
      [true, "Online"],
      [false, "Offline"],
    ] as const) {
      world.online = online;
      for (const tab of ["", "/apps", "/metrics", "/commands", "/settings"]) {
        const view = await mountAt(`/acme/machines/vps-1${tab}`);
        const facts = await within(view.container).findByTestId(
          "machine-facts",
        );
        expect(
          facts.closest('[data-slot="plate-tabs-actions"]'),
          tab,
        ).toBeTruthy();
        expect(facts.textContent, tab).toBe(`${status}1.3.0`);
        // The breadcrumb names the machine: here only screen readers do.
        const heading = within(view.container).getByRole("heading", {
          level: 1,
        });
        expect(heading.textContent, tab).toBe("vps-1");
        expect(heading.className, tab).toContain("sr-only");
        const band = view.container.querySelector('[data-slot="plate-band"]');
        expect(band?.textContent, tab).not.toContain("VPS 1");
        cleanup();
        await alepha?.stop();
        alepha = undefined;
      }
    }
  });

  it("shows the Runners tab when the machine reports runners and hides it otherwise (#Q5672)", async ({
    expect,
  }) => {
    world.withRunners = true;
    const withRunners = await mountAt("/acme/machines/vps-1");
    const tabsWith = await within(withRunners.container).findByTestId(
      "machine-tabs",
    );
    expect(
      within(tabsWith).queryByRole("link", { name: "Runners" }),
    ).toBeTruthy();

    cleanup();
    await alepha?.stop();
    alepha = undefined;

    world.withRunners = false;
    const withoutRunners = await mountAt("/acme/machines/vps-1");
    const tabsWithout = await within(withoutRunners.container).findByTestId(
      "machine-tabs",
    );
    expect(
      within(tabsWithout).queryByRole("link", { name: "Runners" }),
    ).toBeNull();
    expect(
      within(tabsWithout).queryByRole("link", { name: "Overview" }),
    ).toBeTruthy();
  });

  it("keeps a single scroll container on Runners when the machine has no runners", async ({
    expect,
  }) => {
    world.withRunners = false;
    const view = await mountAt("/acme/machines/vps-1/runners");
    await within(view.container).findByTestId("machine-runners-empty");
    const tabs = within(view.container).getByTestId("machine-tabs");
    expect(within(tabs).queryByRole("link", { name: "Runners" })).toBeNull();
    const scrollers = verticalScrollContainers(view.container);
    expect(scrollers).toHaveLength(1);
    expect(scrollers[0].getAttribute("tabindex")).toBe("0");
  });

  it("shows Upgrade pending and cancels it from the machine detail header and Settings danger section (#Q5687)", async ({
    expect,
  }) => {
    world.withRunners = true;
    world.pendingUpgradeVersion = "1.4.0";
    world.upgradeCalls = [];
    const view = await mountAt("/acme/machines/vps-1/settings");
    const badge = await within(view.container).findByTestId(
      "machine-upgrade-pending",
    );
    expect(badge.textContent).toBe("Upgrade pending (1.4.0)");
    expect(
      within(view.container).getByTestId("machine-upgrade-cancel"),
    ).toBeTruthy();

    fireEvent.click(
      within(view.container).getByTestId("machine-upgrade-cancel-header"),
    );
    await waitFor(() => {
      expect(world.upgradeCalls).toHaveLength(1);
    });
    expect(world.upgradeCalls[0]).toMatchObject({
      body: { cancel: true },
    });
    world.pendingUpgradeVersion = undefined;
  });

  it("auto-refreshes Machine console and invalidates project-machines cache when a Bay upgrade completes (#Q5724)", async ({
    expect,
  }) => {
    world.version = "1.3.0";
    world.targetVersion = "1.4.0";
    world.upgradable = true;

    const view = await mountAt("/acme/machines/vps-1/settings");
    const dateTime = alepha!.inject(DateTimeProvider);
    const cache = alepha!.inject(QueryCache);

    // Seed the project machines list cache so we can verify invalidation on settle.
    cache.set(["project-machines", 7], { items: [] });

    const upgradeBtn = await within(view.container).findByTestId(
      "machine-upgrade",
    );
    fireEvent.click(upgradeBtn);

    // Header badge appears and Upgrade button stays disabled/busy while upgrading.
    await waitFor(() => {
      expect(
        within(view.container).getByTestId("machine-upgrading").textContent,
      ).toContain("Upgrading…");
    });
    expect(
      within(view.container)
        .getByTestId("machine-upgrade")
        .hasAttribute("disabled"),
    ).toBe(true);

    // Capture cache generation AFTER start so we specifically prove settlement invalidates it.
    const genAfterStart = cache.generation(["project-machines", 7]);

    // Simulate Bay reconnecting on 1.4.0 before the next poll tick.
    world.version = "1.4.0";
    world.upgradable = false;

    await act(async () => {
      await dateTime.travel([3, "seconds"]);
    });

    await waitFor(() => {
      expect(
        within(view.container).getByTestId("machine-version").textContent,
      ).toBe("1.4.0");
      expect(
        within(view.container).queryByTestId("machine-upgrading"),
      ).toBeNull();
    });
    expect(cache.generation(["project-machines", 7])).toBeGreaterThan(
      genAfterStart,
    );

    // Polling stops once settled.
    const afterSettled = world.getMachineCount;
    await act(async () => {
      await dateTime.travel([10, "seconds"]);
    });
    expect(world.getMachineCount).toBe(afterSettled);
  });

  it("reconciles pending upgrade cancellation triggered from MachineDangerSection and cleans up atom state (#Q5724)", async ({
    expect,
  }) => {
    world.pendingUpgradeVersion = "1.4.0";
    const view = await mountAt("/acme/machines/vps-1/settings");
    const dateTime = alepha!.inject(DateTimeProvider);

    fireEvent.click(
      await within(view.container).findByTestId("machine-upgrade-cancel"),
    );

    await waitFor(() => {
      expect(
        within(view.container).queryByTestId("machine-upgrade-pending"),
      ).toBeNull();
    });
    const storeState = alepha!.store.get(machineUpgradesAtom);
    expect(storeState.pending).toEqual({});
    expect(storeState.cancelledPending).toEqual({});
    expect(storeState.active).toEqual({});

    const afterCancel = world.getMachineCount;
    await act(async () => {
      await dateTime.travel([10, "seconds"]);
    });
    expect(world.getMachineCount).toBe(afterCancel);
  });

  it("polls pendingUpgradeVersion on Machine console and does not leak polling when switching to another machine (#Q5724)", async ({
    expect,
  }) => {
    world.pendingUpgradeVersion = "1.4.0";
    const view = await mountAt("/acme/machines/vps-1");
    const dateTime = alepha!.inject(DateTimeProvider);
    const router = alepha!.inject(ReactRouter);

    await within(view.container).findByTestId("machine-upgrade-pending");

    // Polling ticks while pendingUpgradeVersion is set.
    const beforePoll = world.getMachineCount;
    await act(async () => {
      await dateTime.travel([3, "seconds"]);
    });
    await waitFor(() => {
      expect(world.getMachineCount).toBeGreaterThan(beforePoll);
    });

    // Navigate to vps-2 (no pending upgrade): polling must not run for vps-2.
    await act(async () => {
      await router.push("/acme/machines/vps-2");
    });
    await waitFor(() => {
      expect(
        within(view.container).getByRole("heading", { level: 1 }).textContent,
      ).toBe("vps-2");
    });
    const afterSwitch = world.getMachineCount;
    await act(async () => {
      await dateTime.travel([10, "seconds"]);
    });
    expect(world.getMachineCount).toBe(afterSwitch);
  });

  it("stops polling and clears upgrading state when the upgrade command fails (#Q5724)", async ({
    expect,
  }) => {
    world.version = "1.3.0";
    world.targetVersion = "1.4.0";
    world.upgradable = true;

    const view = await mountAt("/acme/machines/vps-1/settings");
    const dateTime = alepha!.inject(DateTimeProvider);

    fireEvent.click(
      await within(view.container).findByTestId("machine-upgrade"),
    );
    await waitFor(() => {
      expect(
        within(view.container).getByTestId("machine-upgrading"),
      ).toBeTruthy();
    });

    world.commands = [
      {
        id: "00000000-0000-4000-8000-0000000000c9",
        kind: "upgrade",
        status: "failed",
        error: "checksum mismatch",
        createdAt: "2026-12-16T10:01:00.000Z",
      },
    ];

    await act(async () => {
      await dateTime.travel([3, "seconds"]);
    });

    await waitFor(() => {
      expect(
        within(view.container).queryByTestId("machine-upgrading"),
      ).toBeNull();
    });

    const afterFailed = world.getMachineCount;
    await act(async () => {
      await dateTime.travel([10, "seconds"]);
    });
    expect(world.getMachineCount).toBe(afterFailed);
  });
});
