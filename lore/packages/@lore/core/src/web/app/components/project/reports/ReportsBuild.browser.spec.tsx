import { render, screen, waitFor } from "@testing-library/react";
import { Alepha } from "alepha";
import { AlephaDateTime } from "alepha/datetime";
import { AlephaLogger } from "alepha/logger";
import { AlephaContext, AlephaReact } from "alepha/react";
import { AlephaReactI18n } from "alepha/react/i18n";
import { AlephaReactRouter } from "alepha/react/router";
import { LinkProvider } from "alepha/server/links";
import { setupJsdomMocks } from "alepha/testing/react";
import { beforeAll, describe, it } from "vitest";

import { CoreDashboardMetrics } from "../../../../../api/schemas/CoreDashboardMetrics.ts";
import type { ReportsBuild as ReportsBuildData } from "../../../../../api/schemas/reportsBuildSchema.ts";
import { projectFixture } from "../../../../../testing/projectFixture.ts";
import { virtualClientFake } from "../../../../../testing/virtualClientFake.ts";
import { currentProjectAtom } from "../../../atoms/currentProjectAtom.ts";
import { I18n } from "../../../services/I18n.ts";
import { ReportsCsv } from "../../../services/ReportsCsv.ts";
import { ReportsFormat } from "./kit/ReportsFormat.ts";
import ReportsBuild from "./ReportsBuild.client.tsx";

class FakeLinkProvider extends LinkProvider {
  override client(): any {
    return virtualClientFake({});
  }
}

describe("the Build tab (#Q6818)", () => {
  beforeAll(setupJsdomMocks);

  const mount = async (build: Partial<ReportsBuildData>) => {
    const alepha = Alepha.create()
      .with({ provide: LinkProvider, use: FakeLinkProvider })
      .with(AlephaLogger)
      .with(AlephaDateTime)
      .with(AlephaReact)
      .with(AlephaReactI18n)
      .with(AlephaReactRouter)
      .with(I18n)
      .with(CoreDashboardMetrics);

    alepha.inject(ReportsFormat);
    alepha.inject(ReportsCsv);
    await alepha.start();
    alepha.store.set(currentProjectAtom, projectFixture({ slug: "acme" }));
    return render(
      <AlephaContext.Provider value={alepha}>
        <ReportsBuild
          build={{
            period: {
              from: "2026-06-01T00:00:00.000Z",
              to: "2026-06-30T00:00:00.000Z",
              grain: "day",
              days: 30,
            },
            branches: [],
            apps: [],
            verify: {},
            packed: {},
            phases: [],
            runs: [],
            ...build,
          }}
        />
      </AlephaContext.Provider>,
    );
  };

  const run = {
    id: "00000000-0000-4000-8000-000000000001",
    day: "2026-06-12",
    commitSha: "abcdef1234",
    machine: "builder",
    duration: 12,
  };

  it("prints the two commands before the first report", async ({ expect }) => {
    const view = await mount({});

    const code = view.container.querySelector("code")?.textContent;
    expect(code).toContain("alepha verify --report");
    expect(code).toContain("lore build push --project acme");
  });

  it("writes '-' for a size the build does not have, and a change in bytes", async ({
    expect,
  }) => {
    await mount({
      branches: ["main"],
      branch: "main",
      apps: ["apps/web"],
      app: "apps/web",
      machine: "builder",
      runs: [run],
      sizes: {
        clientJs: { value: 2_658_699, previous: 2_657_822 },
        clientCss: { value: 72_860 },
        server: {},
        packed: { value: 9_045_943 },
        clientChunks: { value: 609, previous: 612 },
        dependencies: { value: 217 },
      },
    });

    await waitFor(() => expect(screen.getByText("Client CSS")).toBeTruthy());
    expect(
      screen.getAllByTestId("report-figure").map((it) => it.textContent),
    ).toEqual(["2.66 MB", "72.9 kB", "-", "9.05 MB", "609", "217", "-"]);
    expect(
      screen.getAllByTestId("report-delta").map((it) => it.textContent),
    ).toEqual(["+877 B", "-3"]);
  });

  it("shows the durations of a branch with no size, and names the machine", async ({
    expect,
  }) => {
    await mount({
      branches: ["main"],
      branch: "main",
      machine: "builder",
      runs: [run],
      verify: { value: 12 },
      phases: [
        {
          phase: "test",
          duration: { value: 10 },
          lines: [
            { machine: "builder", points: [{ date: "2026-06-12", value: 10 }] },
            { points: [{ date: "2026-06-12", value: 3 }] },
          ],
        },
      ],
    });

    await waitFor(() => expect(screen.getByText("Tests")).toBeTruthy());
    expect(screen.queryByText("Client CSS")).toBeNull();
    expect(screen.getByTestId("report-figure").textContent).toBe("12 min");
    expect(screen.getByText("main, builder")).toBeTruthy();
    expect(screen.getByText("Unknown machine")).toBeTruthy();
  });
});
