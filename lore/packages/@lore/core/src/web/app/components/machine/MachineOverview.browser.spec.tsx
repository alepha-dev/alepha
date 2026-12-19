import { cleanup, render, screen, within } from "@testing-library/react";
import { Alepha } from "alepha";
import { AlephaDateTime } from "alepha/datetime";
import { AlephaLogger } from "alepha/logger";
import { AlephaContext, AlephaReact } from "alepha/react";
import { AlephaReactI18n, I18nProvider } from "alepha/react/i18n";
import { $page, AlephaReactRouter, ReactRouter } from "alepha/react/router";
import { LinkProvider } from "alepha/server/links";
import { setupJsdomMocks } from "alepha/testing/react";
import { afterEach, beforeAll, describe, it } from "vitest";

import type { MachineDoctorCheck } from "../../../../api/schemas/machineResourceSchema.ts";
import { projectFixture } from "../../../../testing/projectFixture.ts";
import { virtualClientFake } from "../../../../testing/virtualClientFake.ts";
import { currentProjectAtom } from "../../atoms/currentProjectAtom.ts";
import { I18n } from "../../services/I18n.ts";
import MachineOverview from "./MachineOverview.tsx";

const MACHINE = "00000000-0000-4000-8000-0000000000a1";

const world = {
  checks: [] as MachineDoctorCheck[],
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
    await alepha?.stop();
    alepha = undefined;
  });

  const show = async () => {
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
    await alepha.inject(I18nProvider).setLang("en");
    alepha.store.set(
      currentProjectAtom,
      projectFixture({ id: 7, title: "Acme", slug: "acme" }),
    );
    await alepha.inject(ReactRouter).push("/acme/machines/vps-1");
    render(
      <AlephaContext.Provider value={alepha}>
        <MachineOverview />
      </AlephaContext.Provider>,
    );
    await screen.findByTestId("machine-overview");
  };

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
});
