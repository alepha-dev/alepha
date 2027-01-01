import { DialogProvider, Toaster } from "@alepha/ui";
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
import { $page, AlephaReactRouter, ReactRouter } from "alepha/react/router";
import { LinkProvider } from "alepha/server/links";
import { setupJsdomMocks } from "alepha/testing/react";
import { afterEach, beforeAll, describe, it } from "vitest";

import { projectFixture } from "../../../../testing/projectFixture.ts";
import { virtualClientFake } from "../../../../testing/virtualClientFake.ts";
import { currentProjectAtom } from "../../atoms/currentProjectAtom.ts";
import { userProjectsAtom } from "../../atoms/userProjectsAtom.ts";
import { I18n } from "../../services/I18n.ts";
import { PublicUrl } from "../../services/PublicUrl.ts";
import MachineSettings from "./MachineSettings.tsx";

const MACHINE = "00000000-0000-4000-8000-0000000000a1";

const world = {
  home: true,
  ack: 4,
  configError: undefined as string | undefined,
  projectIds: [7] as number[],
  userProjects: [] as Array<Record<string, unknown>>,
  patches: [] as unknown[],
  unlent: [] as unknown[],
  machine: {} as Record<string, unknown>,
};

/**
 * The machine's Settings tab, as `MachineLayout` mounts it.
 */
class Routes {
  machineSettings = $page({
    name: "machineSettings",
    path: "/:projectSlug/machines/:machineSlug/settings",
    component: () => null,
  });
  projectSettingsMachines = $page({
    name: "projectSettingsMachines",
    path: "/:projectSlug/settings/machines",
    component: () => null,
  });
}

class FakeLinkProvider extends LinkProvider {
  override client(): any {
    return virtualClientFake({
      getMachine: async () => ({
        id: MACHINE,
        slug: "nfo-server-1",
        label: "Home server",
        home: world.home,
        homeProjectId: world.home ? 7 : 3,
        homeProjectSlug: world.home ? "acme" : "everyday",
        projectIds: world.projectIds,
        modules: ["runners"],
        upgradable: false,
        configRevision: 4,
        configAckRevision: world.ack,
        ...(world.configError ? { configError: world.configError } : {}),
        can: { update: world.home, delete: world.home, lend: world.home },
        config: {
          runners: {
            enabled: true,
            concurrency: { write: 1, read: 3, chat: 4 },
          },
          metrics: { units: ["caddy.service"] },
          apps: { backup: { bucket: "backups" } },
        },
        configSecretKeys: ["apps:backup:secretAccessKey"],
        inventory: { runners: { user: "nfo", asSelf: true } },
        stats: [],
        events: [],
        commands: [],
        ...world.machine,
      }),
      patchMachineConfig: async (request: unknown) => {
        world.patches.push(request);
        return { revision: 5 };
      },
      unlendMachine: async (request: unknown) => {
        world.unlent.push(request);
        return { ok: true };
      },
      getMachineIngress: async () => ({ mode: "none", tunnelTokenSet: false }),
      listAccounts: async () => ({ items: [] }),
    });
  }
}

/**
 * A machine's Settings tab in the settings kit (#Q5299): typed rows read
 * from the configuration Lore holds, Bay's defaults where it says nothing,
 * a save that sends only what moved at the revision it was read on, Bay's
 * own rules checked before anything is sent, and a lent machine read only
 * under one banner.
 */
describe("MachineSettings", () => {
  beforeAll(() => {
    setupJsdomMocks();
  });

  let alepha: Alepha | undefined;

  afterEach(async () => {
    cleanup();
    world.home = true;
    world.ack = 4;
    world.configError = undefined;
    world.projectIds = [7];
    world.userProjects = [];
    world.patches = [];
    world.unlent = [];
    world.machine = {};
    await alepha?.stop();
    alepha = undefined;
  });

  const show = async () => {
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
    await alepha.start();
    await alepha.inject(I18nProvider).setLang("en");
    alepha.store.set(
      currentProjectAtom,
      projectFixture({ id: 7, title: "Acme", slug: "acme" }),
    );
    alepha.store.set(userProjectsAtom, {
      projects: world.userProjects as any,
      totalCount: world.userProjects.length,
      ownedCount: world.userProjects.length,
      maxProjects: 10,
      canCreate: true,
    });
    await alepha
      .inject(ReactRouter)
      .push("/acme/machines/nfo-server-1/settings");
    render(
      <AlephaContext.Provider value={alepha}>
        <DialogProvider>
          <Toaster />
          <MachineSettings />
        </DialogProvider>
      </AlephaContext.Provider>,
    );
    await screen.findByText("Runners");
  };

  /** A field by its form's id: `<section>-<colon path as underscores>`. */
  const input = (id: string) => {
    const section = id.split("_")[0];
    const element = document.getElementById(
      `machine-config-${section}-${id}`,
    ) as HTMLInputElement | null;
    if (!element) throw new Error(`no field ${id}`);
    return element;
  };

  it("reads typed rows from the configuration, Bay's defaults and the machine's report", async ({
    expect,
  }) => {
    await show();
    expect(input("runners_concurrency_write").value).toBe("1");
    expect(input("runners_concurrency_read").value).toBe("3");
    // Not in the configuration: Bay's default, from the shared schema.
    expect(input("runners_idleTimeout").value).toBe("30m");
    expect(input("metrics_interval").value).toBe("1m");
    expect(input("apps_backup_bucket").value).toBe("backups");
    // A key the machine owns is shown from its report, never edited here.
    expect(screen.getByTestId("machine-config-runners_user").textContent).toBe(
      "nfo",
    );
    expect(
      screen.getByTestId("machine-secret-apps_backup_secretAccessKey")
        .textContent,
    ).toBe("Set");
    expect(
      screen.getByTestId("machine-secret-apps_storage_accessKeyId").textContent,
    ).toBe("Not set");
    expect(
      screen.getByTestId("machine-config-status").getAttribute("data-state"),
    ).toBe("applied");
    expect(screen.queryByText("{")).toBeNull();
  });

  it("sends only the keys that moved, at the revision it read", async ({
    expect,
  }) => {
    await show();
    const save = screen.getByTestId("machine-config-runners-save");
    expect((save as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(input("runners_concurrency_write"), {
      target: { value: "2" },
    });
    fireEvent.change(input("runners_copilotHost"), {
      target: { value: "ghe.example.app" },
    });
    await waitFor(() =>
      expect((save as HTMLButtonElement).disabled).toBe(false),
    );
    fireEvent.click(save);
    await waitFor(() =>
      expect(world.patches).toEqual([
        {
          params: { projectId: 7, machine: MACHINE },
          body: {
            set: {
              "runners:concurrency:write": 2,
              "runners:copilotHost": "ghe.example.app",
            },
            expectedRevision: 4,
          },
        },
      ]),
    );
  });

  it("gives the machine's jobs Docker, off until asked, and says what it allows (#Q6702)", async ({
    expect,
  }) => {
    await show();
    const docker = screen.getByTestId("machine-config-runners_docker");
    expect(docker.getAttribute("aria-checked")).toBe("false");
    expect(screen.getByText(/can become root on the machine/)).toBeDefined();
    fireEvent.click(docker);
    const save = screen.getByTestId("machine-config-runners-save");
    await waitFor(() =>
      expect((save as HTMLButtonElement).disabled).toBe(false),
    );
    fireEvent.click(save);
    await waitFor(() =>
      expect(world.patches).toMatchObject([
        { body: { set: { "runners:docker": true }, expectedRevision: 4 } },
      ]),
    );
  });

  it("turns automatic upgrades off and moves the channel, one patch (#Q6581)", async ({
    expect,
  }) => {
    world.machine = {
      version: "1.9.0",
      upgradeAuto: true,
      upgradeChannel: "stable",
    };
    await show();
    // Not in the configuration: Bay's default, on.
    const auto = screen.getByTestId("machine-config-upgrade_auto");
    expect(auto.getAttribute("aria-checked")).toBe("true");
    expect(screen.queryByTestId("machine-config-upgrade-since")).toBeNull();
    fireEvent.click(auto);
    const save = screen.getByTestId("machine-config-upgrade-save");
    await waitFor(() =>
      expect((save as HTMLButtonElement).disabled).toBe(false),
    );
    fireEvent.click(save);
    await waitFor(() =>
      expect(world.patches).toMatchObject([
        { body: { set: { "upgrade:auto": false }, expectedRevision: 4 } },
      ]),
    );
  });

  it("says from which Bay the upgrade settings apply on an older one (#Q6581)", async ({
    expect,
  }) => {
    world.machine = { version: "1.8.0" };
    await show();
    expect(screen.getByTestId("machine-config-upgrade-since").textContent).toBe(
      "Bay 1.8.0",
    );
  });

  it("offers the button while an automatic upgrade waits, and not while somebody's does (#Q6581)", async ({
    expect,
  }) => {
    world.machine = {
      version: "1.9.0",
      targetVersion: "1.9.1",
      upgradable: true,
      upgradeAuto: true,
      pendingUpgradeVersion: "1.9.1",
      pendingUpgradeAuto: true,
    };
    await show();
    expect(screen.getByTestId("machine-upgrade")).toBeTruthy();
    expect(screen.getByTestId("machine-upgrade-cancel")).toBeTruthy();
    cleanup();
    await alepha?.stop();

    world.machine = { ...world.machine, pendingUpgradeAuto: undefined };
    await show();
    expect(screen.queryByTestId("machine-upgrade")).toBeNull();
    expect(screen.getByTestId("machine-upgrade-cancel")).toBeTruthy();
  });

  it("refuses a value Bay would refuse, naming the key, and sends nothing", async ({
    expect,
  }) => {
    await show();
    fireEvent.change(input("metrics_interval"), { target: { value: "60" } });
    const save = screen.getByTestId("machine-config-metrics-save");
    await waitFor(() =>
      expect((save as HTMLButtonElement).disabled).toBe(false),
    );
    fireEvent.click(save);
    expect(
      (await screen.findByTestId("machine-config-metrics-error")).textContent,
    ).toContain("metrics:interval");
    expect(world.patches).toEqual([]);
  });

  it("says when the machine has not applied the last revision, or refused it", async ({
    expect,
  }) => {
    world.ack = 3;
    await show();
    expect(
      screen.getByTestId("machine-config-status").getAttribute("data-state"),
    ).toBe("waiting");
    cleanup();
    await alepha?.stop();
    world.configError = "runners:user nobody does not exist";
    await show();
    expect(
      screen.getByTestId("machine-config-status").getAttribute("data-state"),
    ).toBe("error");
    expect(screen.getByText("runners:user nobody does not exist")).toBeTruthy();
  });

  it("reads a lent machine only, under one banner naming its home, and offers Detach instead of Delete (#Q5526)", async ({
    expect,
  }) => {
    world.home = false;
    await show();
    expect(screen.getByTestId("machine-lent-banner").textContent).toContain(
      "everyday",
    );
    // New runs is this project's own setting, on a lent machine too (#Q6754).
    expect(screen.getByTestId("machine-lent-banner").textContent).toContain(
      "except New runs on a machine that runs jobs",
    );
    expect(input("runners_concurrency_write").disabled).toBe(true);
    expect(screen.queryByTestId("machine-config-runners-save")).toBeNull();
    expect(screen.queryByTestId("machine-delete")).toBeNull();
    expect(screen.queryByTestId("machine-upgrade")).toBeNull();
    expect(screen.queryByTestId("machine-reenrol")).toBeNull();
    expect(screen.queryByRole("button", { name: "Replace" })).toBeNull();

    const detachBtn = screen.getByTestId("machine-detach") as HTMLButtonElement;
    expect(detachBtn.disabled).toBe(false);
    fireEvent.click(detachBtn);
    const confirm = await screen.findByRole("alertdialog");
    expect(confirm.textContent).toContain("Detach nfo-server-1?");
    fireEvent.click(
      confirm.querySelector("button[data-slot='button']:last-child") ??
        screen.getAllByRole("button", { name: "Detach" }).at(-1)!,
    );
    await waitFor(() => {
      expect(world.unlent).toEqual([
        {
          params: {
            projectId: 7,
            machine: MACHINE,
            otherProjectId: 7,
          },
        },
      ]);
    });
  });

  it("renders ProjectIcon next to lent projects and Lend to... select choices (#Q5675)", async ({
    expect,
  }) => {
    const overviewOf = (
      over: Parameters<typeof projectFixture>[0] & { icon?: string },
    ): Record<string, unknown> => ({
      ...projectFixture(over),
      ...(over.icon ? { icon: over.icon } : {}),
      areaCount: 0,
      owner: true,
      openQuestCount: 0,
      lastActivityAt: "2026-12-16T10:00:00.000Z",
    });
    world.projectIds = [7, 11, 12, 99];
    world.userProjects = [
      overviewOf({ id: 7, title: "Acme", slug: "acme" }),
      overviewOf({
        id: 11,
        title: "Beacon",
        slug: "beacon",
        icon: "00000000-0000-4000-8000-0000000000f1",
      }),
      overviewOf({ id: 12, title: "Cipher", slug: "cipher" }),
      overviewOf({ id: 13, title: "Delta", slug: "delta" }),
    ];
    await show();

    // Known project with icon fileId renders an <img> logo beside its title.
    const beaconRow = screen.getByTestId("machine-shared-project-11");
    expect(beaconRow.textContent).toContain("Beacon");
    const beaconImg = beaconRow.querySelector("img");
    expect(beaconImg).toBeTruthy();
    expect(beaconImg?.getAttribute("alt")).toBe("");

    // Known project without icon renders the coloured initials monogram.
    const cipherRow = screen.getByTestId("machine-shared-project-12");
    expect(cipherRow.textContent).toContain("Cipher");
    expect(within(cipherRow).getByTestId("project-monogram").textContent).toBe(
      "CI",
    );

    // Unknown project ID falls back to `#99` with the image placeholder icon.
    const unknownRow = screen.getByTestId("machine-shared-project-99");
    expect(unknownRow.textContent).toContain("#99");
    expect(unknownRow.querySelector("svg")).toBeTruthy();
    expect(within(unknownRow).queryByTestId("project-monogram")).toBeNull();

    // Lend to... select options render ProjectIcon while preserving exact accessible name.
    const trigger = screen.getByRole("combobox", { name: "Lend to..." });
    fireEvent.click(trigger);
    const deltaOption = await screen.findByRole("option", { name: "Delta" });
    expect(
      within(deltaOption).getByTestId("project-monogram").textContent,
    ).toBe("DE");
  });
});
