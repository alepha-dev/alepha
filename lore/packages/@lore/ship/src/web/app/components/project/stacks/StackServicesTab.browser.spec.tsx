import { DialogProvider, Toaster } from "@alepha/ui";
import { projectFixture } from "@lore/core/testing";
import { currentProjectAtom, I18n } from "@lore/core/web";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { Alepha } from "alepha";
import { AlephaDateTime } from "alepha/datetime";
import { AlephaLogger } from "alepha/logger";
import { AlephaContext, AlephaReact } from "alepha/react";
import { AlephaReactI18n, I18nProvider } from "alepha/react/i18n";
import { LinkProvider } from "alepha/server/links";
import { setupJsdomMocks } from "alepha/testing/react";
import { afterEach, beforeAll, describe, it } from "vitest";

import type { StackServicesResource } from "../../../../../api/schemas/stackServicesResourceSchema.ts";
import { ShipI18n } from "../../../services/ShipI18n.ts";
import StackServicesTab from "./StackServicesTab.tsx";

const REQUEST = "00000000-0000-4000-8000-0000000000f1";

const SERVICES: StackServicesResource = {
  revision: 3,
  services: [
    {
      name: "web",
      kind: "app",
      app: "shop",
      routes: ["@"],
      state: "degraded",
      running: true,
      replicaCount: 3,
      replicas: [
        { index: 1, healthy: true, restarts: 0 },
        { index: 2, healthy: false, restarts: 4 },
        { index: 3, healthy: true, restarts: 0 },
      ],
    },
    {
      name: "db",
      kind: "service",
      routes: [],
      state: "running",
      running: true,
    },
  ],
  volumes: [],
};

/** Every logs request the tab sent, by its body. */
const asked: Array<Record<string, unknown>> = [];

class FakeLinks extends LinkProvider {
  override client(): any {
    const answers: Record<string, (args: any) => unknown> = {
      listStackServices: () => SERVICES,
      requestStackLogs: (args) => {
        asked.push(args.body);
        return { request: REQUEST };
      },
      readStackLogs: () => ({
        status: "done",
        lines: [{ raw: "[#2] listening" }],
      }),
    };
    return new Proxy(
      {},
      {
        get: (_target, name: string) =>
          Object.assign(async (args: unknown) => answers[name]?.(args), {
            can: () => true,
          }),
      },
    );
  }
}

/**
 * The Services tab of a stack environment, for an app service running
 * several replicas: how many serve, one chip per replica, and a log viewer
 * that reads every replica's lines or one's.
 */
describe("StackServicesTab, with replicas", () => {
  beforeAll(() => {
    setupJsdomMocks();
  });

  let alepha: Alepha | undefined;

  afterEach(async () => {
    cleanup();
    await alepha?.stop();
    alepha = undefined;
    asked.length = 0;
  });

  const show = async () => {
    alepha = Alepha.create()
      .with(AlephaLogger)
      .with(AlephaDateTime)
      .with({ provide: LinkProvider, use: FakeLinks })
      .with(AlephaReact)
      .with(AlephaReactI18n);
    alepha.inject(I18n);
    alepha.inject(ShipI18n);
    await alepha.start();
    await alepha.inject(I18nProvider).setLang("en");
    alepha.store.set(currentProjectAtom, {
      ...projectFixture(),
      slug: "acme",
      permissions: ["*"],
    } as never);
    render(
      <AlephaContext.Provider value={alepha}>
        <DialogProvider>
          <Toaster />
          <StackServicesTab
            target={{
              projectId: 1,
              stackId: "00000000-0000-4000-8000-000000000001",
              environmentId: "00000000-0000-4000-8000-0000000000e1",
            }}
            stackName="shop"
            env="production"
          />
        </DialogProvider>
      </AlephaContext.Provider>,
    );
    await screen.findByTestId("stack-service-web");
  };

  it("says how many replicas serve, with one chip each, and none for a service running one", async ({
    expect,
  }) => {
    await show();
    const web = screen.getByTestId("stack-service-web");
    expect(web.textContent).toContain("2/3 healthy");
    for (const i of [1, 2, 3]) {
      expect(
        web.querySelector(`[data-testid="replica-${i}"]`)?.textContent,
      ).toBe(`#${i}`);
    }
    expect(
      web.querySelector('[data-testid="replica-2"]')?.getAttribute("title"),
    ).toBe("Replica #2, restarted 4 times");
    expect(
      screen
        .getByTestId("stack-service-db")
        .querySelector('[data-testid="replica-badges"]'),
    ).toBeNull();
  });

  it("reads every replica's logs, then one replica's when its filter is picked", async ({
    expect,
  }) => {
    await show();
    fireEvent.click(screen.getByTestId("stack-service-web-logs"));
    await screen.findByTestId("stack-logs-replicas");
    expect(asked).toEqual([{ service: "web", lines: 200 }]);
    expect(
      screen.getByTestId("stack-logs-replica-all").getAttribute("aria-pressed"),
    ).toBe("true");

    fireEvent.click(screen.getByTestId("stack-logs-replica-2"));
    await waitFor(() =>
      expect(asked).toEqual([
        { service: "web", lines: 200 },
        { service: "web", lines: 200, replica: 2 },
      ]),
    );
    await waitFor(() =>
      expect(
        screen.getByTestId("stack-logs-replica-2").getAttribute("aria-pressed"),
      ).toBe("true"),
    );
  });

  it("offers no replica filter for a service running one", async ({
    expect,
  }) => {
    await show();
    fireEvent.click(screen.getByTestId("stack-service-db-logs"));
    await screen.findByTestId("stack-service-logs");
    expect(screen.queryByTestId("stack-logs-replicas")).toBeNull();
  });
});
