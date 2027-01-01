import { Toaster } from "@alepha/ui";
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
import { afterEach, beforeAll, describe, it, vi } from "vitest";

import type { MachineDoctorCheck } from "../../../../api/schemas/machineResourceSchema.ts";
import { projectFixture } from "../../../../testing/projectFixture.ts";
import { virtualClientFake } from "../../../../testing/virtualClientFake.ts";
import { assistantAskAtom } from "../../atoms/assistantAskAtom.ts";
import { currentProjectAtom } from "../../atoms/currentProjectAtom.ts";
import {
  type AgentTextRunDialogProps,
  AgentTextRunSlot,
} from "../../registries/AgentTextRunSlot.ts";
import { I18n } from "../../services/I18n.ts";
import MachineOverview from "./MachineOverview.tsx";

const MACHINE = "00000000-0000-4000-8000-0000000000a1";

const world = {
  checks: [] as MachineDoctorCheck[],
  runDialog: undefined as AgentTextRunDialogProps | undefined,
};

/**
 * Stands in for `@lore/prompts`' dialog: records what the page hands it.
 */
const recordRunDialog = (props: AgentTextRunDialogProps) => {
  world.runDialog = props;
};

const FakeRunDialog = (props: AgentTextRunDialogProps) => {
  recordRunDialog(props);
  return props.open ? <div data-testid="fake-agent-run-dialog" /> : null;
};

class Routes {
  machineOverview = $page({
    name: "machineOverview",
    path: "/:projectSlug/machines/:machineSlug",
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
        platform: "linux",
        arch: "x64",
        modules: ["apps", "metrics"],
        ingress: "none",
        upgradable: false,
        configRevision: 1,
        configAckRevision: 1,
        can: { update: true, delete: true, lend: true },
        config: {},
        configSecretKeys: [],
        inventory: {
          hostname: "vps-1.example.app",
          os: "Ubuntu 24.04",
          cpus: 4,
          doctor: { checks: world.checks },
        },
        stats: [],
        events: [],
        commands: [],
      }),
    });
  }
}

describe("MachineOverview", () => {
  beforeAll(() => {
    setupJsdomMocks();
  });

  let alepha: Alepha | undefined;

  afterEach(async () => {
    cleanup();
    world.checks = [];
    world.runDialog = undefined;
    vi.restoreAllMocks();
    await alepha?.stop();
    alepha = undefined;
  });

  const show = async (
    options: {
      run?: boolean;
      project?: Parameters<typeof projectFixture>[0];
    } = {},
  ) => {
    alepha = Alepha.create()
      .with(AlephaLogger)
      .with(AlephaDateTime)
      .with({ provide: LinkProvider, use: FakeLinkProvider })
      .with(AlephaReact)
      .with(AlephaReactRouter)
      .with(AlephaReactI18n)
      .with(I18n);
    alepha.inject(Routes);
    if (options.run) {
      alepha.inject(AgentTextRunSlot).fill({ Dialog: FakeRunDialog });
    }
    await alepha.start();
    await alepha.inject(I18nProvider).setLang("en");
    alepha.store.set(
      currentProjectAtom,
      projectFixture({
        id: 7,
        title: "Acme",
        slug: "acme",
        ...options.project,
      }),
    );
    await alepha.inject(ReactRouter).push("/acme/machines/vps-1");
    render(
      <AlephaContext.Provider value={alepha}>
        <Toaster />
        <MachineOverview />
      </AlephaContext.Provider>,
    );
    await screen.findByTestId("machine-overview");
  };

  /**
   * The fix actions are behind the card's "..." button (#Q6847).
   */
  const openFixMenu = async () => {
    fireEvent.click(screen.getByRole("button", { name: "Alert actions" }));
    return screen.findByRole("menu");
  };

  it("draws the system's logo beside its name (#Q6745)", async ({ expect }) => {
    await show();
    const logo = screen.getByTestId("machine-system-logo");
    expect(logo.dataset.system).toBe("ubuntu");
    expect(logo.parentElement?.textContent).toBe("Ubuntu 24.04");
  });

  it("omits the alerts card when doctor reports no checks", async ({
    expect,
  }) => {
    await show();
    expect(screen.queryByTestId("machine-overview-alerts")).toBeNull();
    expect(
      screen.getByTestId("machine-module-apps").getAttribute("data-health"),
    ).toBe("healthy");
  });

  it("renders an Alerts card for both module and non-module doctor checks and styles unhealthy module chips (#Q5674)", async ({
    expect,
  }) => {
    world.checks = [
      {
        module: "apps",
        check: "apps.cert",
        level: "warn",
        line: "TLS certificate expires in 3 days",
      },
      {
        module: "metrics",
        check: "metrics.collector",
        level: "fail",
        line: "Metrics collector service is stopped",
      },
      {
        module: "backups",
        check: "backups.stale",
        level: "fail",
        line: "Last database backup is 48 hours old",
      },
      {
        module: "upgrade",
        check: "upgrade.pending",
        level: "warn",
        line: "Bay upgrade requires a restart",
      },
    ];
    await show();

    const card = screen.getByTestId("machine-overview-alerts");
    const items = within(card).getAllByTestId("machine-overview-alert");
    expect(items).toHaveLength(4);
    expect(card.textContent).toContain("Alerts");
    expect(card.textContent).toContain("apps");
    expect(card.textContent).toContain("Warning");
    expect(card.textContent).toContain("TLS certificate expires in 3 days");
    expect(card.textContent).toContain("metrics");
    expect(card.textContent).toContain("Metrics collector service is stopped");
    expect(card.textContent).toContain("backups");
    expect(card.textContent).toContain("Error");
    expect(card.textContent).toContain("Last database backup is 48 hours old");
    expect(card.textContent).toContain("upgrade");
    expect(card.textContent).toContain("Bay upgrade requires a restart");

    const appsChip = screen.getByTestId("machine-module-apps");
    expect(appsChip.dataset.health).toBe("unhealthy");
    expect(appsChip.dataset.severity).toBe("warn");
    expect(appsChip.className).toContain("text-warning-text");
    expect(appsChip.className).not.toContain("text-muted-foreground");

    const metricsChip = screen.getByTestId("machine-module-metrics");
    expect(metricsChip.dataset.health).toBe("unhealthy");
    expect(metricsChip.dataset.severity).toBe("fail");
    expect(metricsChip.className).toContain("text-danger-text");
    expect(metricsChip.className).not.toContain("text-muted-foreground");
  });

  it("shows Fix with Lore on the alerts card only when Agents are enabled and starts a Lore session (#Q5717)", async ({
    expect,
  }) => {
    world.checks = [
      {
        module: "backups",
        check: "backups.stale",
        level: "fail",
        line: "Last database backup is 48 hours old",
      },
      {
        module: "apps",
        check: "apps.cert",
        level: "warn",
        line: "TLS certificate expires in 3 days",
      },
    ];
    await show();

    // Agents OFF by default -> action hidden.
    await openFixMenu();
    expect(screen.getByTestId("machine-overview-fix-copy")).toBeTruthy();
    expect(screen.queryByTestId("machine-overview-fix-with-lore")).toBeNull();

    // Agents ON and busy -> action visible but disabled.
    alepha!.store.set(assistantAskAtom, { available: true, busy: true });
    const busyBtn = await screen.findByTestId("machine-overview-fix-with-lore");
    expect(busyBtn.getAttribute("aria-disabled")).toBe("true");

    // Agents ON and idle -> clicking publishes assistantAskAtom.request.
    alepha!.store.set(assistantAskAtom, { available: true, busy: false });
    await waitFor(() =>
      expect(
        screen
          .getByTestId("machine-overview-fix-with-lore")
          .getAttribute("aria-disabled"),
      ).not.toBe("true"),
    );
    fireEvent.click(screen.getByTestId("machine-overview-fix-with-lore"));

    const request = alepha!.store.get(assistantAskAtom).request;
    expect(request?.id).toBeTruthy();
    expect(request?.message).toContain("VPS 1 (`vps-1`)");
    expect(request?.message).toContain(
      "- [fail] (backups) Last database backup is 48 hours old",
    );
    expect(request?.message).toContain(
      "- [warn] (apps) TLS certificate expires in 3 days",
    );
  });

  const backupAlert: MachineDoctorCheck = {
    module: "backups",
    check: "backups.stale",
    level: "fail",
    line: "Last database backup is 48 hours old",
  };

  it("copies the Fix with Lore prompt to the clipboard, with Agents off too (#Q5854)", async ({
    expect,
  }) => {
    world.checks = [backupAlert];
    const writeText = vi.fn(async (_text: string) => {});
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });
    await show();

    await openFixMenu();
    fireEvent.click(screen.getByTestId("machine-overview-fix-copy"));
    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
    const text = writeText.mock.calls[0][0];
    expect(text).toContain("VPS 1 (`vps-1`)");
    expect(text).toContain(
      "- [fail] (backups) Last database backup is 48 hours old",
    );
    expect(await screen.findByText("Prompt copied")).toBeTruthy();
  });

  it("offers Run only with the Prompts dialog, the capability and the permissions, and hands it the prompt (#Q5854)", async ({
    expect,
  }) => {
    world.checks = [backupAlert];

    // Unfilled slot: no Run.
    await show();
    await openFixMenu();
    expect(screen.queryByTestId("machine-overview-fix-run")).toBeNull();
    cleanup();
    await alepha?.stop();

    // Prompts off: no Run.
    await show({ run: true, project: { capabilities: ["plan", "ship"] } });
    await openFixMenu();
    expect(screen.queryByTestId("machine-overview-fix-run")).toBeNull();
    cleanup();
    await alepha?.stop();

    // A rank without prompt:manage: no Run.
    await show({
      run: true,
      project: {
        rank: { key: "member", name: "Member" },
        permissions: ["machine:read", "machine:update"],
      },
    });
    await openFixMenu();
    expect(screen.queryByTestId("machine-overview-fix-run")).toBeNull();
    cleanup();
    await alepha?.stop();

    await show({ run: true });
    expect(screen.queryByTestId("fake-agent-run-dialog")).toBeNull();
    await openFixMenu();
    fireEvent.click(screen.getByTestId("machine-overview-fix-run"));
    // The dialog lives outside the menu: it stays once the menu is gone.
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    expect(screen.getByTestId("fake-agent-run-dialog")).toBeTruthy();
    expect(world.runDialog?.projectId).toBe(7);
    expect(world.runDialog?.projectSlug).toBe("acme");
    expect(world.runDialog?.title).toBe("Fix the alerts of VPS 1");
    expect(world.runDialog?.text).toContain(
      "- [fail] (backups) Last database backup is 48 hours old",
    );
  });
});
