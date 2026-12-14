import { projectFixture, virtualClientFake } from "@lore/core/testing";
import { Alepha } from "alepha";
import { AlephaDateTime } from "alepha/datetime";
import { AlephaLogger } from "alepha/logger";
import { AlephaReact } from "alepha/react";
import { AlephaReactI18n } from "alepha/react/i18n";
import { AlephaReactRouter } from "alepha/react/router";
import { LinkProvider } from "alepha/server/links";
import { afterEach, describe, it } from "vitest";

import { userProjectsAtom } from "../src/web/app/atoms/userProjectsAtom.ts";
import { CoreRouter } from "../src/web/app/CoreRouter.ts";
import { dashboardKeyOf } from "../src/web/app/ProjectRouter.ts";

const row = {
  ...projectFixture({ id: 7, title: "Acme", slug: "acme" }),
  areaCount: 0,
  openQuestCount: 0,
  owner: true,
  lastActivityAt: "2026-01-01T00:00:00.000Z",
};

class FakeProjectLinkProvider extends LinkProvider {
  public order: string[] = [];
  public dashboardCalls: Array<{ projectId: number; dashboard?: string }> = [];
  public resolveProject!: () => void;
  public answer: Record<string, unknown> = { ...row, member: undefined };

  override client(): any {
    return virtualClientFake({
      getProjectBySlug: () => {
        this.order.push("getProjectBySlug:start");
        return new Promise((resolve) => {
          this.resolveProject = () => {
            this.order.push("getProjectBySlug:done");
            resolve(this.answer);
          };
        });
      },
      countInbox: async () => ({ unread: 0 }),
      getProjectDashboard: async ({
        params,
        query,
      }: {
        params: { projectId: number };
        query: { dashboard?: string };
      }) => {
        this.order.push("getProjectDashboard:start");
        this.dashboardCalls.push({
          projectId: params.projectId,
          dashboard: query.dashboard,
        });
        return { cards: [], dashboards: [] };
      },
    });
  }
}

describe("ProjectRouter dashboard batching (#Q5151)", () => {
  let alepha: Alepha | undefined;

  afterEach(async () => {
    await alepha?.stop();
    alepha = undefined;
  });

  const start = async () => {
    alepha = Alepha.create()
      .with(AlephaLogger)
      .with(AlephaDateTime)
      .with({ provide: LinkProvider, use: FakeProjectLinkProvider })
      .with(AlephaReact)
      .with(AlephaReactRouter)
      .with(AlephaReactI18n);
    const router = alepha.inject(CoreRouter);
    const provider = alepha.inject(FakeProjectLinkProvider);
    await alepha.start();
    alepha.store.set(userProjectsAtom, {
      projects: [row],
      totalCount: 1,
      ownedCount: 1,
      maxProjects: 50,
      canCreate: true,
    });
    const projectLoader = router.projectRouter.project.options
      .loader as unknown as (ctx: {
      params: { projectSlug: string };
      url: URL;
    }) => Promise<unknown>;
    const dashboardLoader = router.projectDashboard.options
      .loader as unknown as () => Promise<unknown>;
    return { provider, projectLoader, dashboardLoader };
  };

  it("starts the dashboard read with getProjectBySlug and reuses it in the dashboard loader", async ({
    expect,
  }) => {
    const { provider, projectLoader, dashboardLoader } = await start();

    const layout = projectLoader({
      params: { projectSlug: "acme" },
      url: new URL("http://localhost/acme"),
    });

    // Before the slug answers: both reads are in flight, so the browser's
    // BatchCollector sends them in ONE `/api/_batch`.
    expect(provider.order).toContain("getProjectBySlug:start");
    expect(provider.order).toContain("getProjectDashboard:start");
    expect(provider.order).not.toContain("getProjectBySlug:done");

    provider.resolveProject();
    await layout;
    await dashboardLoader();

    expect(provider.dashboardCalls).toEqual([
      { projectId: 7, dashboard: undefined },
    ]);
  });

  it("reads again when the slug answers with another project than the rail's row", async ({
    expect,
  }) => {
    const { provider, projectLoader, dashboardLoader } = await start();
    provider.answer = { ...row, id: 8, member: undefined };

    const layout = projectLoader({
      params: { projectSlug: "acme" },
      url: new URL("http://localhost/acme"),
    });
    provider.resolveProject();
    await layout;
    await dashboardLoader();

    expect(provider.dashboardCalls).toEqual([
      { projectId: 7, dashboard: undefined },
      { projectId: 8, dashboard: undefined },
    ]);
  });

  it("starts nothing for a page of the project that is not a dashboard", async ({
    expect,
  }) => {
    const { provider, projectLoader } = await start();

    const layout = projectLoader({
      params: { projectSlug: "acme" },
      url: new URL("http://localhost/acme/quests"),
    });
    provider.resolveProject();
    await layout;

    expect(provider.dashboardCalls).toEqual([]);
  });
});

describe("dashboardKeyOf", () => {
  it("answers the dashboard a project URL opens, and undefined for any other page", ({
    expect,
  }) => {
    expect(dashboardKeyOf("/acme")).toBe("");
    expect(dashboardKeyOf("/acme/")).toBe("");
    expect(dashboardKeyOf("/acme/dashboards/ops")).toBe("ops");
    expect(dashboardKeyOf("/acme/dashboards/caf%C3%A9")).toBe("café");
    expect(dashboardKeyOf("/acme/quests")).toBeUndefined();
    expect(dashboardKeyOf("/acme/dashboards")).toBeUndefined();
    expect(dashboardKeyOf("/acme/dashboards/ops/edit")).toBeUndefined();
  });
});
