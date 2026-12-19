import { DialogProvider, Toaster } from "@alepha/ui";
import {
  cleanup,
  fireEvent,
  render,
  waitFor,
  within,
} from "@testing-library/react";
import { Alepha } from "alepha";
import { AlephaDateTime } from "alepha/datetime";
import { AlephaLogger } from "alepha/logger";
import { AlephaContext, AlephaReact } from "alepha/react";
import { AlephaReactI18n, I18nProvider } from "alepha/react/i18n";
import { $page, AlephaReactRouter, ReactRouter } from "alepha/react/router";
import { LinkProvider } from "alepha/server/links";
import { setupJsdomMocks } from "alepha/testing/react";
import { afterEach, beforeAll, describe, it } from "vitest";

import { projectFixture } from "../../../../testing/projectFixture.ts";
import { virtualClientFake } from "../../../../testing/virtualClientFake.ts";
import { currentProjectAtom } from "../../atoms/currentProjectAtom.ts";
import { userProjectsAtom } from "../../atoms/userProjectsAtom.ts";
import { I18n } from "../../services/I18n.ts";
import { MemberFeedHub } from "../../services/MemberFeedHub.ts";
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
  pendingUpgradeVersion: undefined as string | undefined,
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
      getMachine: async () => ({
        id: MACHINE,
        slug: "vps-1",
        label: "VPS 1",
        online: true,
        home: true,
        homeProjectId: 7,
        homeProjectSlug: "acme",
        projectIds: [7],
        version: "1.3.0",
        modules: ["apps", "metrics", "runners"],
        upgradable: false,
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
        commands: [],
      }),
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
      upgradeMachine: async (request: unknown) => {
        world.upgradeCalls.push(request);
        world.pendingUpgradeVersion = undefined;
        return { cancelled: true, version: "1.4.0" };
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
    await alepha?.stop();
    alepha = undefined;
  });

  const mountAt = async (path: `/${string}`) => {
    alepha = Alepha.create()
      .with(AlephaLogger)
      .with(AlephaDateTime)
      .with({ provide: LinkProvider, use: FakeLinkProvider })
      .with(AlephaReact)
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
    expect(badge.textContent).toContain("Upgrade pending");
    expect(badge.textContent).toContain("1.4.0");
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
});
