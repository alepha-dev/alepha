import { projectFixture } from "@lore/core/testing";
import { currentProjectAtom, I18n } from "@lore/core/web";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Alepha } from "alepha";
import { AlephaDateTime } from "alepha/datetime";
import { AlephaLogger } from "alepha/logger";
import { AlephaContext, AlephaReact } from "alepha/react";
import { AlephaReactI18n, I18nProvider } from "alepha/react/i18n";
import { LinkProvider } from "alepha/server/links";
import { afterEach, describe, it } from "vitest";

import { ShipI18n } from "../../../services/ShipI18n.ts";
import StackServiceBackups from "./StackServiceBackups.tsx";

class FakeLinkProvider extends LinkProvider {
  public responses: Record<string, unknown> = {};

  override client(): any {
    return new Proxy(
      {},
      {
        get: (_target, prop: string) => async () => this.responses[prop] ?? {},
      },
    );
  }
}

const TARGET = {
  projectId: 1,
  stackId: "00000000-0000-4000-8000-000000000010",
  environmentId: "00000000-0000-4000-8000-000000000011",
};

const HOST = {
  id: "00000000-0000-4000-8000-000000000020",
  slug: "vps-3",
  online: true,
  deployAllowed: true,
};

describe("StackServiceBackups (#Q5486)", () => {
  let alepha: Alepha | undefined;

  afterEach(async () => {
    cleanup();
    await alepha?.stop();
    alepha = undefined;
  });

  const show = async (
    view: Record<string, unknown>,
    extraResponses: Record<string, unknown> = {},
    service = "db",
  ) => {
    alepha = Alepha.create()
      .with(AlephaLogger)
      .with(AlephaDateTime)
      .with({ provide: LinkProvider, use: FakeLinkProvider })
      .with(AlephaReact)
      .with(AlephaReactI18n);
    alepha.inject(I18n);
    alepha.inject(ShipI18n);
    await alepha.start();
    await alepha.inject(I18nProvider).setLang("en");

    alepha.store.set(currentProjectAtom, {
      ...projectFixture(),
      permissions: ["*"],
    } as never);
    (alepha.inject(LinkProvider) as FakeLinkProvider).responses = {
      getStackBackups: view,
      ...extraResponses,
    };

    render(
      <AlephaContext.Provider value={alepha}>
        <StackServiceBackups target={TARGET} service={service} />
      </AlephaContext.Provider>,
    );
    await screen.findByTestId("stack-service-backups");
  };

  it("renders the service's own dump, policy, and restore test details, and no other's", async ({
    expect,
  }) => {
    const view = {
      status: "reported",
      host: HOST,
      reportedAt: "2026-12-18T12:00:00.000Z",
      services: [
        {
          service: "db",
          machineApp: "lore.db",
          hookKind: "postgres",
          instance: {
            app: "lore.db",
            env: "next",
            running: true,
            backups: true,
            problems: [],
            stack: "lore",
            service: "db",
            serviceKind: "service",
            lastBackupAt: "2026-12-18T11:30:00.000Z",
            backup: {
              state: "ok",
              policy: {
                enabled: true,
                schedule: "cron 0 * * * *",
                retention: "24h / 14d / 8w / 12m",
                onDeploy: false,
              },
              last: {
                at: "2026-12-18T11:30:00.000Z",
                key: "stacks/lore-next/db/2026-12-18T11-30-00.000Z.dump.gz",
                kind: "postgres",
                storedBytes: 262144,
                durationMs: 1200,
              },
              verify: {
                at: "2026-12-18T11:35:00.000Z",
                ok: true,
                durationMs: 3400,
                counts: {
                  tables: 42,
                  foreignKeys: 18,
                  indexes: 60,
                  sequences: 12,
                },
              },
            },
          },
          events: [],
        },
        {
          service: "analytics",
          machineApp: "lore.analytics",
          hookKind: "postgres",
          instance: {
            app: "lore.analytics",
            env: "next",
            running: true,
            backups: true,
            problems: [],
            stack: "lore",
            service: "analytics",
            serviceKind: "service",
            backup: {
              state: "failing",
              verify: {
                at: "2026-12-18T11:45:00.000Z",
                ok: false,
                error: "pg_restore exited 1",
                durationMs: 900,
              },
            },
          },
          events: [],
        },
      ],
    };
    await show(view);

    const dbPanel = await screen.findByTestId("backup-panel");
    expect(dbPanel.textContent).toContain("db");
    expect(dbPanel.textContent).not.toContain("pg_restore exited 1");
    expect(dbPanel.textContent).toContain("postgres");
    expect(dbPanel.textContent).toContain("Backed up");
    expect(dbPanel.textContent).toContain("cron 0 * * * *");
    expect(dbPanel.textContent).toContain(
      "42 tables, 18 FKs, 60 indexes, 12 sequences",
    );
    // Stack service dumps do not support restore --dry-run.
    expect(screen.queryByTestId("backup-restore-dry")).toBeNull();

    cleanup();
    await alepha?.stop();
    await show(view, {}, "analytics");
    const analyticsPanel = await screen.findByTestId("backup-panel");
    expect(analyticsPanel.textContent).toContain("Failing");
    expect(analyticsPanel.textContent).toContain("pg_restore exited 1");
  });

  it("says so when the service declares no backup hook", async ({ expect }) => {
    await show({
      status: "reported",
      host: HOST,
      reportedAt: "2026-12-18T12:00:00.000Z",
      services: [],
    });

    expect(
      await screen.findByText("This service declares no backup hook."),
    ).toBeTruthy();
  });

  it("shows not-reported rather than empty when inventory has not arrived yet", async ({
    expect,
  }) => {
    await show({
      status: "not-reported",
      host: HOST,
      services: [],
    });

    expect(
      await screen.findByText("The machine has not reported this copy yet."),
    ).toBeTruthy();
  });

  it("normalizes TypeScript Bay backups-list results when listing restore points", async ({
    expect,
  }) => {
    const payload = JSON.stringify({
      status: "done",
      backup: {
        count: 1,
        backups: [
          {
            key: "lore-next/db/20261218T110000Z.dump.gz",
            at: "2026-12-18T11:00:00.000Z",
            storedBytes: 2_097_152,
            tag: "pre-deploy",
          },
        ],
      },
    });
    await show(
      {
        status: "reported",
        host: HOST,
        env: "next",
        reportedAt: "2026-12-18T12:00:00.000Z",
        services: [
          {
            service: "db",
            machineApp: "lore.db",
            hookKind: "postgres",
            instance: {
              app: "lore.db",
              env: "next",
              running: true,
              backups: true,
              problems: [],
              stack: "lore",
              service: "db",
              serviceKind: "service",
              backup: { state: "ok" },
            },
            events: [],
          },
        ],
      },
      {
        sendStackBackupCommand: {
          id: "00000000-0000-4000-8000-000000000099",
          kind: "backups-list",
          status: "done",
        },
        getStackBackupCommandResult: new Blob([payload], {
          type: "application/json",
        }),
      },
    );

    const listBtn = await screen.findByTestId("backup-list");
    fireEvent.click(listBtn);

    const points = await screen.findByTestId("backup-points");
    expect(points.textContent).toContain("pre-deploy");
    expect(points.textContent).toContain("2.0 MB");
  });
});
