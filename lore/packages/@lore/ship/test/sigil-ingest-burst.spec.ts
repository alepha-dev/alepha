import { SIGIL_INGEST_PATH } from "@alepha/lore/sigil";
import { projectCapabilities, projects } from "@lore/core/schemas";
import { Alepha } from "alepha";
import {
  type AnalyticsDataset,
  AnalyticsProvider,
  type AnalyticsRow,
  OrmAnalyticsProvider,
} from "alepha/api/analytics";
import { AlephaApiUsers, UserService } from "alepha/api/users";
import { AlephaEmail } from "alepha/email";
import { $repository, AlephaOrm } from "alepha/orm";
import { AlephaSecurity } from "alepha/security";
import { AlephaServer, ServerProvider } from "alepha/server";
import { afterEach, describe, it } from "vitest";

import {
  DeployAnalytics,
  LoreShipApi,
  SigilTokenService,
} from "../src/api/index.ts";
import { sigils } from "../src/schemas/index.ts";

class Repositories {
  projects = $repository(projects);
  capabilities = $repository(projectCapabilities);
  sigils = $repository(sigils);
}

/**
 * The relational backend, counting the writes of `sigil_requests`.
 */
class CountingAnalyticsProvider extends OrmAnalyticsProvider {
  public writes: number[] = [];

  public override async record(
    dataset: AnalyticsDataset,
    rows: AnalyticsRow[],
  ): Promise<void> {
    if (dataset.name === "sigil_requests") this.writes.push(rows.length);
    await super.record(dataset, rows);
  }
}

/**
 * Request durations are buffered (#Q6076). On Postgres, where the queue on
 * the same rows was seen, with `alepha test --dialect postgres`.
 */
describe("sigil ingest, a burst of request durations", () => {
  let running: Alepha | undefined;

  afterEach(async () => {
    await running?.stop();
    running = undefined;
  });

  const setup = async () => {
    const alepha = Alepha.create({
      env: {
        LOG_LEVEL: "error",
        SERVER_PORT: 0,
        SERVER_HOST: "127.0.0.1",
        DATABASE_URL: ":memory:",
      },
    })
      .with({ provide: AnalyticsProvider, use: CountingAnalyticsProvider })
      .with(AlephaOrm)
      .with(AlephaServer)
      .with(AlephaSecurity)
      .with(AlephaEmail)
      .with(AlephaApiUsers)
      .with(LoreShipApi);
    running = alepha;
    const repos = alepha.inject(Repositories);
    const analytics = alepha.inject(DeployAnalytics);
    const tokens = alepha.inject(SigilTokenService);
    await alepha.start();

    const owner = await alepha
      .inject(UserService)
      .createUser({ username: "burst-owner" });
    const project = await repos.projects.create({
      title: "Burst",
      slug: "burst",
      createdBy: owner.id,
    });
    await repos.capabilities.create({
      projectId: project.id,
      key: "ship",
      options: { track: true },
    });

    const app = async (name: string) => {
      const minted = await tokens.mint(project.id);
      const sigil = await repos.sigils.create({
        projectId: project.id,
        name,
        tokenHash: minted.hash,
        tokenPrefix: minted.prefix,
        kinds: ["vitals"],
      });
      const post = async (requests: unknown[]) => {
        const response = await fetch(
          `${alepha.inject(ServerProvider).hostname}${SIGIL_INGEST_PATH}`,
          {
            method: "POST",
            headers: {
              "content-type": "application/json",
              authorization: `Bearer ${minted.token}`,
            },
            body: JSON.stringify({ requests }),
          },
        );
        return response.status;
      };
      return { sigil, post };
    };

    const counts = async (sigilId: string) => {
      const result = await analytics.requests.query({
        since: "2000-01-01",
        where: { sigilId: { inArray: [sigilId] } },
        groupBy: ["route"],
        select: { samples: "sum" },
      });
      return Object.fromEntries(
        result.rows.map((row) => [String(row.route), Number(row.samples)]),
      );
    };

    return {
      repos,
      analytics,
      app,
      counts,
      provider: alepha.inject(CountingAnalyticsProvider),
    };
  };

  const line = (route: string, count: number) => ({
    route,
    method: "GET",
    status: "2xx",
    bucket: 2,
    count,
  });

  it("writes the rows of concurrent batches once per flush, with exact counts", async ({
    expect,
  }) => {
    const t = await setup();
    const shop = await t.app("shop");

    const statuses = await Promise.all(
      Array.from({ length: 40 }, () =>
        shop.post([line("/api/orders", 3), line("/api/users", 1)]),
      ),
    );
    await t.analytics.requests.flush();

    expect(new Set(statuses)).toEqual(new Set([204]));
    // One per second at most on a slow host, never one per batch.
    expect(t.provider.writes.length).toBeLessThan(10);
    expect(Math.max(...t.provider.writes)).toBe(2);
    expect(await t.counts(shop.sigil.id)).toEqual({
      "/api/orders": 120,
      "/api/users": 40,
    });
  });

  it("keeps the other apps' rows when an app is deleted while its own are buffered", async ({
    expect,
  }) => {
    const t = await setup();
    const kept = await t.app("kept");
    const deleted = await t.app("deleted");
    await t.analytics.requests.recordMany([
      ...["/a", "/b"].map((route) => ({
        sigilId: kept.sigil.id,
        route,
        method: "GET",
        status: "2xx",
        bucket: 1,
        samples: 5,
      })),
      {
        sigilId: deleted.sigil.id,
        route: "/a",
        method: "GET",
        status: "2xx",
        bucket: 1,
        samples: 7,
      },
    ]);
    await t.repos.sigils.deleteById(deleted.sigil.id);
    await t.analytics.requests.flush();

    // The shared flush, then one write per app.
    expect(t.provider.writes).toEqual([3, 2, 1]);
    expect(await t.counts(kept.sigil.id)).toEqual({ "/a": 5, "/b": 5 });
    expect(await t.counts(deleted.sigil.id)).toEqual({});
  });
});
