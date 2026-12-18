import { DialogProvider, Toaster } from "@alepha/ui";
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
import { $page, AlephaReactRouter, ReactRouter } from "alepha/react/router";
import { LinkProvider } from "alepha/server/links";
import { setupJsdomMocks } from "alepha/testing/react";
import { afterEach, beforeAll, describe, it } from "vitest";

import { projectFixture } from "../../../../testing/projectFixture.ts";
import { virtualClientFake } from "../../../../testing/virtualClientFake.ts";
import { currentProjectAtom } from "../../atoms/currentProjectAtom.ts";
import { I18n } from "../../services/I18n.ts";
import MachineMetrics from "./MachineMetrics.tsx";

const world = {
  empty: false,
  asked: [] as string[],
};

const gauge = (min: number, avg: number, max: number) => ({ min, avg, max });

const point = (at: string, cpu: number) => ({
  at,
  gauges: {
    "cpu.percent": gauge(cpu - 5, cpu, cpu + 5),
    "memory.percent": gauge(40, 42, 44),
    "load.1": gauge(0.5, 1, 1.5),
  },
});

/**
 * The machine's Metrics tab, as `MachineLayout` mounts it.
 */
class Routes {
  machineMetrics = $page({
    name: "machineMetrics",
    path: "/:projectSlug/machines/:machineSlug/metrics",
    component: () => null,
  });
}

class FakeLinkProvider extends LinkProvider {
  override client(): any {
    return virtualClientFake({
      getMachine: async () => ({
        id: "00000000-0000-4000-8000-0000000000a1",
        slug: "box",
        online: true,
        version: "1.3.0",
        modules: ["metrics"],
        can: { update: true, delete: false, lend: false },
        stats: [],
        events: [],
        commands: [],
        configSecretKeys: [],
      }),
      getMachineMetrics: async (request: { query: { range: string } }) => {
        world.asked.push(request.query.range);
        if (world.empty) {
          return {
            range: request.query.range,
            from: "2026-12-14T12:00:00.000Z",
            to: "2026-12-15T12:00:00.000Z",
            bucketSeconds: 600,
            points: [],
            summary: {},
            estimated: false,
          };
        }
        return {
          range: request.query.range,
          from: "2026-12-14T12:00:00.000Z",
          to: "2026-12-15T12:00:00.000Z",
          bucketSeconds: 600,
          points: [
            point("2026-12-15T11:40:00.000Z", 20),
            point("2026-12-15T11:50:00.000Z", 40),
          ],
          summary: {
            "cpu.percent": gauge(15, 30, 45),
            "memory.percent": gauge(40, 42, 44),
            "load.1": gauge(0.5, 1, 1.5),
          },
          estimated: false,
          last: {
            at: "2026-12-15T11:55:00.000Z",
            gauges: {
              "cpu.percent": 37.25,
              "memory.percent": 43,
              "memory.used": 8 * 1024 ** 3,
              "memory.total": 16 * 1024 ** 3,
              "load.1": 1.2,
              "cpu.count": 8,
              "uptime.seconds": 3 * 86_400 + 4 * 3_600,
            },
          },
        };
      },
    });
  }
}

/**
 * The Metrics tab (#Q5212, #Q5311): its range in `?range=` (24 hours unless
 * asked), the machine's state strip, one card per gauge with its current value
 * and its `min · avg · max` spread, and what an empty machine says.
 */
describe("MachineMetrics", () => {
  beforeAll(() => {
    setupJsdomMocks();
  });

  let alepha: Alepha | undefined;

  afterEach(async () => {
    cleanup();
    world.empty = false;
    world.asked = [];
    await alepha?.stop();
    alepha = undefined;
  });

  const show = async (path: `/${string}` = "/acme/machines/box/metrics") => {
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
    await alepha.inject(ReactRouter).push(path);
    render(
      <AlephaContext.Provider value={alepha}>
        <DialogProvider>
          <Toaster />
          <MachineMetrics />
        </DialogProvider>
      </AlephaContext.Provider>,
    );
    return alepha;
  };

  it("draws the last 24 hours by default: the state strip and a card per gauge", async ({
    expect,
  }) => {
    await show();
    expect(
      (await screen.findByTestId("machine-metrics-cpu-current")).textContent,
    ).toBe("37.3%");
    expect(world.asked).toEqual(["24h"]);
    expect(screen.getByTestId("machine-metrics-cpu-spread").textContent).toBe(
      "min 15% · avg 30% · max 45%",
    );
    expect(screen.queryByTestId("machine-metrics-estimated")).toBeNull();
    expect(screen.getByTestId("machine-metrics-memory").textContent).toContain(
      "8 GB of 16 GB",
    );
    expect(screen.getByTestId("machine-metrics-load").textContent).toContain(
      "8 CPUs",
    );
    // No disk gauge in what the machine sent: no disk card.
    expect(screen.queryByTestId("machine-metrics-disk")).toBeNull();
    const strip = screen.getByTestId("machine-metrics-strip").textContent;
    expect(strip).toContain("Online");
    expect(strip).toContain("3 d 4 h");
    expect(strip).toContain("1.3.0");
    // Top filter bar sits outside the scrolling AccountPage as a full-bleed
    // chrome bar matching ReportsFilterBar (#Q5523).
    const bar = screen.getByTestId("machine-stats-range");
    expect(bar.className).toContain("chrome");
    expect(bar.className).toContain("border-b");
    expect(bar.closest('[data-slot="account-page"]')).toBeNull();
    expect(
      screen
        .getByTestId("machine-metrics-strip")
        .closest('[data-slot="account-page"]'),
    ).not.toBeNull();
  });

  it("switches the range, asks the server for it and keeps it in the URL", async ({
    expect,
  }) => {
    const app = await show();
    await screen.findByTestId("machine-metrics-cpu");
    fireEvent.keyDown(screen.getByRole("combobox", { name: "Range" }), {
      key: "ArrowDown",
    });
    fireEvent.click(await screen.findByRole("option", { name: "Last 7 days" }));
    await waitFor(() => expect(world.asked).toContain("7d"));
    await waitFor(() =>
      expect(app.inject(ReactRouter).query?.range).toBe("7d"),
    );
  });

  it("follows the URL back: the select shows the range the URL holds", async ({
    expect,
  }) => {
    const app = await show("/acme/machines/box/metrics?range=7d");
    await screen.findByTestId("machine-metrics-cpu");
    expect(
      screen.getByRole("combobox", { name: "Range" }).textContent,
    ).toContain("Last 7 days");
    // What Back does: the URL moves, the page follows it.
    await app.inject(ReactRouter).push("/acme/machines/box/metrics?range=24h");
    await waitFor(() =>
      expect(
        screen.getByRole("combobox", { name: "Range" }).textContent,
      ).toContain("Last 24 hours"),
    );
    await waitFor(() => expect(world.asked).toContain("24h"));
  });

  it("opens on the range the URL names", async ({ expect }) => {
    await show("/acme/machines/box/metrics?range=30d");
    await screen.findByTestId("machine-metrics-cpu");
    expect(world.asked).toEqual(["30d"]);
  });

  it("says a machine with no reading in the range sent none", async ({
    expect,
  }) => {
    world.empty = true;
    await show();
    expect(
      (await screen.findByTestId("machine-metrics-empty")).textContent,
    ).toBe("The machine sent no reading in this range.");
    expect(screen.queryByTestId("machine-metrics-cpu")).toBeNull();
  });
});
