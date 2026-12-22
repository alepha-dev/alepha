import { SIGIL_INGEST_PATH } from "@alepha/lore/sigil";
import { projectCapabilities, projects } from "@lore/core/schemas";
import { Alepha } from "alepha";
import { AlephaApiUsers, UserService } from "alepha/api/users";
import { AlephaEmail } from "alepha/email";
import {
  LogDestinationProvider,
  MemoryDestinationProvider,
} from "alepha/logger";
import { $repository, AlephaOrm } from "alepha/orm";
import { AlephaSecurity } from "alepha/security";
import { AlephaServer, ServerProvider } from "alepha/server";
import { AlephaServerCors } from "alepha/server/cors";
import { AlephaFake } from "alepha/testing/faker";
import { describe, expect, it } from "vitest";

import {
  DeployAnalytics,
  ProjectErrorRuleService,
  SigilIngestService,
  SigilTokenService,
} from "../src/api/index.ts";
import { LoreShipApi } from "../src/api/index.ts";
import {
  projectErrors,
  sigilErrorGroups,
  sigils,
  sigilSessions,
} from "../src/schemas/index.ts";

class Probe {
  projects = $repository(projects);
  capabilities = $repository(projectCapabilities);
  sigils = $repository(sigils);
  sessions = $repository(sigilSessions);
  errorGroups = $repository(sigilErrorGroups);
  projectErrors = $repository(projectErrors);
}

/**
 * Views and vitals, read back through the `$analytics()` datasets they are
 * now the only write for — see `SigilIngestService.absorbViews`'s doc.
 *
 * `groupBy` names every dimension a hit carries, so these come back as close
 * to "one row per hit-shape" as the dataset allows: `readViews` returns one
 * row per `(hour, path, country)`; `readVitals` returns one row per bucket,
 * since a bucket is a dimension on the dataset, so a metric/path with two
 * populated buckets comes back as two rows.
 */
const readReferrers = async (analytics: DeployAnalytics, sigilId: string) => {
  const result = await analytics.views.query({
    since: "2000-01-01",
    where: { sigilId: { inArray: [sigilId] } },
    groupBy: ["referrer"],
    select: { count: "sum" },
  });
  return (result.rows as unknown as Array<{ referrer: string; count: number }>)
    .slice()
    .sort((a, b) => a.referrer.localeCompare(b.referrer));
};

const readMeasures = async (analytics: DeployAnalytics, sigilId: string) => {
  const result = await analytics.views.query({
    since: "2000-01-01",
    where: { sigilId: { inArray: [sigilId] } },
    select: { count: "sum", engaged: "sum", entries: "sum" },
  });
  const row = result.rows[0];
  return {
    count: Number(row?.count ?? 0),
    engaged: Number(row?.engaged ?? 0),
    entries: Number(row?.entries ?? 0),
  };
};

const readBy = async (
  analytics: DeployAnalytics,
  sigilId: string,
  dimension: "campaign" | "device" | "traffic" | "auth",
) => {
  const result = await analytics.views.query({
    since: "2000-01-01",
    where: { sigilId: { inArray: [sigilId] } },
    groupBy: [dimension],
    select: { count: "sum" },
  });
  return (result.rows as any[])
    .map((r) => ({ value: String(r[dimension]), count: Number(r.count) }))
    .sort((a, b) => a.value.localeCompare(b.value));
};

const readViews = async (analytics: DeployAnalytics, sigilId: string) => {
  const result = await analytics.views.query({
    since: "2000-01-01",
    where: { sigilId: { inArray: [sigilId] } },
    groupBy: ["hour", "path", "country"],
    select: { count: "sum" },
  });
  return result.rows as unknown as Array<{
    hour: string;
    path: string;
    country: string;
    count: number;
  }>;
};

const readVitals = async (analytics: DeployAnalytics, sigilId: string) => {
  const result = await analytics.vitals.query({
    since: "2000-01-01",
    where: { sigilId: { inArray: [sigilId] } },
    groupBy: ["hour", "metric", "path", "bucket"],
    select: { samples: "sum" },
  });
  return result.rows as unknown as Array<{
    hour: string;
    metric: string;
    path: string;
    bucket: number;
    samples: number;
  }>;
};

const readRequests = async (analytics: DeployAnalytics, sigilId: string) => {
  await analytics.requests.flush();
  const result = await analytics.requests.query({
    since: "2000-01-01",
    where: { sigilId: { inArray: [sigilId] } },
    groupBy: ["route", "method", "status", "bucket"],
    select: { samples: "sum" },
  });
  return result.rows as unknown as Array<{
    route: string;
    method: string;
    status: string;
    bucket: number;
    samples: number;
  }>;
};

/**
 * Every capability switched on, which is what most tests here want as a
 * baseline so their subject is the one thing they vary.
 *
 * A capability row exists only for an enabled capability, so a project
 * created without one accepts nothing - and a test that forgot this would
 * pass while asserting on empty tables. Only the two the ingest gate reads
 * are listed: `ship` with `track` on (what `features.sigils` used to be) and
 * `plan` with `feedback` on, which the `feedback` kind additionally needs.
 */
const allOn: CapabilityFixture[] = [
  { key: "ship", options: { track: true } },
  { key: "plan", options: { feedback: true } },
];

interface CapabilityFixture {
  key: "plan" | "remember" | "ship";
  options: Record<string, boolean>;
}

/**
 * Boots a real HTTP server rather than calling handlers directly.
 *
 * The routes under test are `$route`, not `$action`, and the difference is
 * invisible to a handler call: it only shows up in the URL the server binds. A
 * route mistakenly declared as `$action` would answer every direct-call test
 * and 404 every real client.
 */
const setup = async (
  over: { kinds?: string[]; capabilities?: CapabilityFixture[] } = {},
) => {
  // `warn`, not `error`: what the sink says about a batch it refused is part
  // of the contract (see `SigilIngestController.onRefused`).
  const alepha = Alepha.create({
    env: {
      LOG_LEVEL: "warn",
      SERVER_PORT: 0,
      SERVER_HOST: "127.0.0.1",
      DATABASE_URL: ":memory:",
      PUBLIC_URL: "https://lore.test",
    },
  }).with({ provide: LogDestinationProvider, use: MemoryDestinationProvider });

  alepha.with(AlephaOrm);
  alepha.with(AlephaServer);
  alepha.with(AlephaServerCors);
  alepha.with(AlephaSecurity);
  alepha.with(AlephaEmail);
  alepha.with(AlephaApiUsers);
  alepha.with(AlephaFake);
  alepha.with(LoreShipApi);

  const probe = alepha.inject(Probe);
  const analytics = alepha.inject(DeployAnalytics);
  const tokens = alepha.inject(SigilTokenService);
  const server = alepha.inject(ServerProvider);
  const users = alepha.inject(UserService);
  const service = alepha.inject(SigilIngestService);
  await alepha.start();

  // A real user row: `project_error_ignore_rules.createdBy` carries a foreign key to
  // it, so a made-up id fails the constraint rather than the assertion.
  const owner = await users.createUser({ username: "owner" });

  const project = await probe.projects.create({
    title: "Test",
    // Written explicitly because this fixture bypasses `createProject`, which
    // is what normally derives it. Every production row has one (the backfill
    // filled the rest), and `configFor` builds `feedbackUrl` from it — so a
    // slug-less fixture would test a shape that cannot occur.
    slug: "test",
    createdBy: owner.id,
  });

  for (const capability of over.capabilities ?? allOn) {
    await probe.capabilities.create({
      projectId: project.id,
      key: capability.key,
      options: capability.options,
    });
  }

  const minted = await tokens.mint(project.id);
  const sigil = await probe.sigils.create({
    projectId: project.id,
    name: "demo",
    tokenHash: minted.hash,
    tokenPrefix: minted.prefix,
    kinds: over.kinds ?? ["beacon", "vitals", "errors", "feedback"],
  });

  // Built from the package's own constants, not from literals. That is what
  // makes these tests a contract rather than a restatement: they prove the
  // sink serves the exact paths the cable calls, and they break if either side
  // moves. The cable fails open, so nothing else would notice.
  const post = (body: unknown, token: string | undefined = minted.token) =>
    fetch(`${server.hostname}${SIGIL_INGEST_PATH}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify(body),
    });

  return {
    alepha,
    probe,
    analytics,
    owner,
    project,
    sigil,
    service,
    token: minted.token,
    post,
    logs: alepha.inject(MemoryDestinationProvider),
  };
};

const anError = (over: Record<string, unknown> = {}) => ({
  name: "TypeError",
  message: "Cannot read properties of undefined",
  stack: "TypeError: boom\n    at cart (app.iHryQ0pA.js:12:3)",
  sourceUrl: "https://demo.example.com/cart",
  origin: "client",
  ...over,
});

describe("sigil ingest", () => {
  it("aggregates views on write instead of storing one row per hit", async () => {
    const { analytics, sigil, post } = await setup();

    for (let i = 0; i < 5; i++) {
      const res = await post({ views: [{ path: "/home" }] });
      expect(res.status).toBe(204);
    }

    const rows = await readViews(analytics, sigil.id);
    expect(rows).toHaveLength(1);
    expect(rows[0].count).toBe(5);
  });

  it("stores the referrer host the browser reported", async () => {
    const { analytics, sigil, post } = await setup();

    const res = await post({
      views: [{ path: "/", referrer: "news.ycombinator.com" }],
    });
    expect(res.status).toBe(204);

    expect(await readReferrers(analytics, sigil.id)).toEqual([
      { referrer: "news.ycombinator.com", count: 1 },
    ]);
  });

  it("folds a view with no referrer into `direct`", async () => {
    const { analytics, sigil, post } = await setup();

    // What every client-side navigation looks like, and what an older client
    // predating the field sends for a landing view too.
    const res = await post({ views: [{ path: "/" }] });
    expect(res.status).toBe(204);

    expect(await readReferrers(analytics, sigil.id)).toEqual([
      { referrer: "direct", count: 1 },
    ]);
  });

  it("folds a value that is not a bare host into `direct`", async () => {
    const { analytics, sigil, post } = await setup();

    // The envelope is accepted from anyone holding the token, so the sink
    // cannot assume the browser helper produced this. A half-parsed URL in a
    // leaderboard reads as data; `direct` reads as unknown.
    const res = await post({
      views: [
        { path: "/", referrer: "https://evil.example/path?token=abc" },
        { path: "/", referrer: "has spaces" },
      ],
    });
    expect(res.status).toBe(204);

    expect(await readReferrers(analytics, sigil.id)).toEqual([
      { referrer: "direct", count: 2 },
    ]);
  });

  it("keeps two different referrers in two buckets", async () => {
    const { analytics, sigil, post } = await setup();

    const res = await post({
      views: [
        { path: "/", referrer: "news.ycombinator.com" },
        { path: "/", referrer: "news.ycombinator.com" },
        { path: "/", referrer: "www.google.com" },
        { path: "/" },
      ],
    });
    expect(res.status).toBe(204);

    expect(await readReferrers(analytics, sigil.id)).toEqual([
      { referrer: "direct", count: 1 },
      { referrer: "news.ycombinator.com", count: 2 },
      { referrer: "www.google.com", count: 1 },
    ]);
  });

  it("counts a page load as an entry and a navigation as only a view", async () => {
    const { analytics, sigil, post } = await setup();

    const res = await post({
      views: [
        { path: "/", entry: true },
        { path: "/docs" },
        { path: "/docs/guides" },
      ],
    });
    expect(res.status).toBe(204);

    // One arrival, three pages. `entries` is what a landing-page report and a
    // bounce rate are computed from; `count` cannot answer either.
    expect(await readMeasures(analytics, sigil.id)).toEqual({
      count: 3,
      entries: 1,
      engaged: 0,
    });
  });

  it("records an engagement without inflating the view count", async () => {
    const { analytics, sigil, post } = await setup();

    const res = await post({
      views: [{ path: "/", entry: true }],
      engagements: [{ path: "/" }],
    });
    expect(res.status).toBe(204);

    expect(await readMeasures(analytics, sigil.id)).toEqual({
      count: 1,
      entries: 1,
      engaged: 1,
    });
  });

  it("accepts an engagement arriving in a later batch than its view", async () => {
    const { analytics, sigil, post } = await setup();

    // The real sequence: the view flushes at LCP, the engagement lands when
    // the visitor finally scrolls. Analytics Engine is append-only, so these
    // are two rows whose measures sum.
    expect((await post({ views: [{ path: "/", entry: true }] })).status).toBe(
      204,
    );
    expect((await post({ engagements: [{ path: "/" }] })).status).toBe(204);

    expect(await readMeasures(analytics, sigil.id)).toEqual({
      count: 1,
      entries: 1,
      engaged: 1,
    });
  });

  it("ignores engagements when the sigil cannot report views", async () => {
    const { analytics, sigil, post } = await setup({ kinds: ["errors"] });

    const res = await post({ engagements: [{ path: "/" }] });
    expect(res.status).toBe(204);

    expect(await readMeasures(analytics, sigil.id)).toEqual({
      count: 0,
      entries: 0,
      engaged: 0,
    });
  });

  it("stores the campaign tag, and `none` for an untagged view", async () => {
    const { analytics, sigil, post } = await setup();

    const res = await post({
      views: [{ path: "/", entry: true, campaign: "hn" }, { path: "/docs" }],
    });
    expect(res.status).toBe(204);

    expect(await readBy(analytics, sigil.id, "campaign")).toEqual([
      { value: "hn", count: 1 },
      { value: "none", count: 1 },
    ]);
  });

  it("folds a campaign that is not a plain slug into `none`", async () => {
    const { analytics, sigil, post } = await setup();

    // The envelope is accepted from any token holder, so an unbounded or
    // structured value must not be allowed to mint dimension rows.
    const res = await post({
      views: [{ path: "/", entry: true, campaign: "<script>/../x" }],
    });
    expect(res.status).toBe(204);

    expect(await readBy(analytics, sigil.id, "campaign")).toEqual([
      { value: "none", count: 1 },
    ]);
  });

  it("stores the device the proxy stamped, defaulting to desktop", async () => {
    const { analytics, sigil, post } = await setup();

    expect(
      (await post({ views: [{ path: "/" }], device: "mobile" })).status,
    ).toBe(204);
    // An older app's proxy sends no device at all.
    expect((await post({ views: [{ path: "/about" }] })).status).toBe(204);

    expect(await readBy(analytics, sigil.id, "device")).toEqual([
      { value: "desktop", count: 1 },
      { value: "mobile", count: 1 },
    ]);
  });

  it("stores the traffic kind the proxy stamped, defaulting to human", async () => {
    const { analytics, sigil, post } = await setup();

    expect(
      (await post({ views: [{ path: "/" }], traffic: "bot" })).status,
    ).toBe(204);
    expect(
      (await post({ views: [{ path: "/docs" }], traffic: "human" })).status,
    ).toBe(204);
    // An app whose proxy predates the stamp sends nothing. Counting its
    // readers as crawlers is the one direction this may not be wrong in, so
    // silence reads as a person.
    expect((await post({ views: [{ path: "/about" }] })).status).toBe(204);

    expect(await readBy(analytics, sigil.id, "traffic")).toEqual([
      { value: "bot", count: 1 },
      { value: "human", count: 2 },
    ]);
  });

  it("stores the auth stamp, defaulting to anon", async () => {
    const { analytics, sigil, post } = await setup();

    expect((await post({ views: [{ path: "/" }], auth: "user" })).status).toBe(
      204,
    );
    expect(
      (await post({ views: [{ path: "/docs" }], auth: "anon" })).status,
    ).toBe(204);
    // ⚠️ An app whose proxy predates the stamp sends nothing, and an app that
    // keeps its token in memory sends nothing forever - its browser reaches
    // the proxy with a `fetch` carrying cookies and no `Authorization`
    // header, so there is no session to read. Counting either as signed in is
    // the direction this may not be wrong in: silence is anonymous.
    expect((await post({ views: [{ path: "/about" }] })).status).toBe(204);

    expect(await readBy(analytics, sigil.id, "auth")).toEqual([
      { value: "anon", count: 2 },
      { value: "user", count: 1 },
    ]);
  });

  it("keeps signed-in and signed-out views in separate buckets", async () => {
    const { analytics, sigil, post } = await setup();

    // Same hour, same path, same everything else. The bucket key has to
    // separate them or one audience's views land under the other's.
    expect((await post({ views: [{ path: "/" }], auth: "user" })).status).toBe(
      204,
    );
    expect((await post({ views: [{ path: "/" }], auth: "anon" })).status).toBe(
      204,
    );

    expect(await readBy(analytics, sigil.id, "auth")).toEqual([
      { value: "anon", count: 1 },
      { value: "user", count: 1 },
    ]);
  });

  it("gives a session to the visitor a proxy stamped human, and none to a declared bot", async () => {
    const { probe, sigil, post } = await setup();

    // Same stamp, two destinations: the views dataset takes both, sessions
    // only the person (a declared bot has no session, visit or log row).
    expect(
      (await post({ views: [{ path: "/" }], traffic: "bot", visitor: "v-bot" }))
        .status,
    ).toBe(204);
    expect(
      (
        await post({
          views: [{ path: "/" }],
          traffic: "human",
          visitor: "v-human",
        })
      ).status,
    ).toBe(204);

    const rows = await probe.sessions.findMany({
      where: { sigilId: { eq: sigil.id } },
    });
    expect(rows.map((row) => row.visitorHash)).toEqual(["v-human"]);
  });

  it("refuses an unknown token", async () => {
    const { post } = await setup();

    const res = await post({ views: [{ path: "/" }] }, "sg_nope");
    expect(res.status).toBe(401);
  });

  it("ignores a kind the sigil does not carry", async () => {
    const { analytics, sigil, post } = await setup({ kinds: ["errors"] });

    const res = await post({ views: [{ path: "/home" }] });
    expect(res.status).toBe(204);

    const rows = await readViews(analytics, sigil.id);
    expect(rows).toHaveLength(0);
  });

  /*
    One negative case per gate. A mistyped kind — `"error"` for `"errors"` —
    does not throw, it silently disables that capability for every sigil
    forever, and the only symptom is a table that stays empty. `carries()` takes
    a `SigilKind` so the compiler catches the typo; these prove the three arms
    are wired to the three kinds they claim.
  */
  it("refuses vitals from a sigil without the vitals kind", async () => {
    const { analytics, sigil, post } = await setup({
      kinds: ["beacon", "errors"],
    });

    const res = await post({
      vitals: [{ path: "/home", metric: "lcp", value: 900 }],
    });
    expect(res.status).toBe(204);

    expect(await readVitals(analytics, sigil.id)).toHaveLength(0);
  });

  it("refuses errors from a sigil without the errors kind", async () => {
    const { probe, project, sigil, post } = await setup({
      kinds: ["beacon", "vitals"],
    });

    const res = await post({ errors: [anError()] });
    expect(res.status).toBe(204);

    // Neither table, not just the inbox.
    expect(
      await probe.errorGroups.findMany({
        where: { sigilId: { eq: sigil.id } },
      }),
    ).toHaveLength(0);
    expect(
      await probe.projectErrors.findMany({
        where: { projectId: { eq: project.id } },
      }),
    ).toHaveLength(0);
  });

  it("writes nothing at all when the sigils master switch is off", async () => {
    const { analytics, probe, project, sigil, post } = await setup({
      capabilities: [{ key: "plan", options: { feedback: true } }],
    });

    const res = await post({
      views: [{ path: "/home" }],
      vitals: [{ path: "/home", metric: "lcp", value: 900 }],
      errors: [anError()],
      visitor: "v1",
    });
    expect(res.status).toBe(204);

    expect(await readViews(analytics, sigil.id)).toHaveLength(0);
    expect(await readVitals(analytics, sigil.id)).toHaveLength(0);
    expect(
      await probe.projectErrors.findMany({
        where: { projectId: { eq: project.id } },
      }),
    ).toHaveLength(0);
    // The visitor hash is a view-side write too, and it is the one that is
    // personal data: it must not survive the master switch either.
    expect(
      await probe.sessions.findMany({ where: { sigilId: { eq: sigil.id } } }),
    ).toHaveLength(0);
  });

  it("keeps only the kinds the sigil allows", async () => {
    // `gatesFor` used to be read twice — once to advertise via
    // `/sigils/config`, once to gate the write — and the pair had to agree.
    // The advertisement is gone: an app declares what it sends in its own
    // `SIGIL_CONFIG`, and this half decides what is kept. Vitals is withheld
    // via the sigil's own kinds.
    const { analytics, sigil, post } = await setup({
      kinds: ["beacon", "errors", "feedback"],
    });

    await post({
      views: [{ path: "/home" }],
      vitals: [{ path: "/home", metric: "lcp", value: 900 }],
    });

    expect(await readViews(analytics, sigil.id)).toHaveLength(1);
    expect(await readVitals(analytics, sigil.id)).toHaveLength(0);
  });

  it("survives a proxy that stamps an empty country", async () => {
    const { analytics, sigil, post } = await setup();

    // `country` is `z.string().max(8).optional()`, so `""` is valid on the
    // wire. `absorbViews` normalises it with `||`, not `??` — an empty
    // string is falsy but not `undefined`, so `?? "ZZ"` would let it through
    // unnormalised.
    const res = await post({ views: [{ path: "/home" }], country: "" });
    expect(res.status).toBe(204);

    const rows = await readViews(analytics, sigil.id);
    expect(rows).toHaveLength(1);
    expect(rows[0].country).toBe("ZZ");
  });

  it("keeps one session per visitor however many pages they load", async () => {
    const { probe, sigil, post } = await setup();

    await post({ views: [{ path: "/a" }, { path: "/b" }], visitor: "v1" });
    await post({ views: [{ path: "/c" }], visitor: "v1" });
    await post({ views: [{ path: "/a" }], visitor: "v2" });

    const rows = await probe.sessions.findMany({
      where: { sigilId: { eq: sigil.id } },
    });
    expect(rows).toHaveLength(2);
  });

  /**
   * The sink half of the per-stamp batching fix (`SigilSinkProvider`).
   *
   * A reporter used to fold a whole flush window into one envelope carrying
   * one stamp, so several visitors arrived as one. The sink already attributes
   * per envelope, and this pins that: two envelopes, two visitors, two
   * countries, and neither borrowing the other's.
   */
  it("attributes each envelope to its own visitor and country", async () => {
    const { analytics, probe, sigil, post } = await setup();

    await post({ views: [{ path: "/a" }], visitor: "alice", country: "FR" });
    await post({ views: [{ path: "/b" }], visitor: "bob", country: "JP" });

    const sessions = await probe.sessions.findMany({
      where: { sigilId: { eq: sigil.id } },
    });
    expect(sessions).toHaveLength(2);

    const rows = await readViews(analytics, sigil.id);
    expect(rows.map((r) => `${r.path}:${r.country}`).sort()).toEqual([
      "/a:FR",
      "/b:JP",
    ]);
  });

  it("strips the query string so storage stays bounded by page count", async () => {
    const { analytics, sigil, post } = await setup();

    await post({ views: [{ path: "/search?q=a" }] });
    await post({ views: [{ path: "/search?q=b" }] });

    const rows = await readViews(analytics, sigil.id);
    expect(rows).toHaveLength(1);
    expect(rows[0].path).toBe("/search");
    expect(rows[0].count).toBe(2);
  });

  it("stores server request durations as a histogram, behind the vitals kind (#Q3777)", async () => {
    const { analytics, sigil, post } = await setup();
    const line = {
      route: "/api/orders/:id",
      method: "get",
      status: "2xx" as const,
      bucket: 2,
      count: 3,
    };

    await post({ requests: [line, line] });
    await post({ requests: [{ ...line, bucket: 40, count: 1 }] });

    const rows = await readRequests(analytics, sigil.id);
    const byBucket = new Map(rows.map((row) => [row.bucket, row]));
    // Folded within an envelope and summed across two.
    expect(byBucket.get(2)?.samples).toBe(6);
    expect(byBucket.get(2)?.method).toBe("GET");
    // A bucket past the overflow is clamped onto it.
    expect(byBucket.get(9)?.samples).toBe(1);

    const other = await setup({ kinds: ["beacon", "errors"] });
    await other.post({ requests: [line] });
    expect(await readRequests(other.analytics, other.sigil.id)).toHaveLength(0);
  });

  it("keeps vitals as bucket counts rather than samples", async () => {
    const { analytics, sigil, post } = await setup();

    await post({ vitals: [{ path: "/home", metric: "lcp", value: 900 }] });
    await post({ vitals: [{ path: "/home", metric: "lcp", value: 950 }] });
    await post({ vitals: [{ path: "/home", metric: "lcp", value: 5000 }] });

    const rows = await readVitals(analytics, sigil.id);
    // 900 and 950 both land in the first bucket (<= 1000); 5000 in the fifth.
    // Accumulated across three separate batches, so this is also the guard
    // that the increment reads the stored value rather than overwriting it.
    // Unlike the deleted legacy table, an empty bucket has no row at all — a
    // bucket is a dataset dimension now, not one of seven columns on a
    // single row — so only the two populated buckets come back.
    const byBucket = new Map(rows.map((row) => [row.bucket, row.samples]));
    expect([...byBucket.keys()].sort((a, b) => a - b)).toEqual([0, 5]);
    expect(byBucket.get(0)).toBe(2);
    expect(byBucket.get(5)).toBe(1);
  });

  /**
   * The lost-update race the JSON column made unavoidable: with a
   * read-modify-write, two samples for the same `(hour, metric, path)` in
   * flight together both read the same "before" and one overwrites the other.
   * A column per bucket made it `b0 = b0 + excluded.b0` in one statement on
   * the legacy table; the `$analytics()` dataset that replaced it upserts the
   * same way, keyed on `(hour, sigilId, metric, path, bucket)` — concurrency
   * still costs nothing.
   */
  it("does not lose concurrent samples for the same bucket", async () => {
    const { analytics, sigil, post } = await setup();

    await Promise.all(
      Array.from({ length: 8 }, () =>
        post({ vitals: [{ path: "/race", metric: "lcp", value: 900 }] }),
      ),
    );

    const rows = (await readVitals(analytics, sigil.id)).filter(
      (row) => row.path === "/race",
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].samples).toBe(8);
  });

  /**
   * One batch, many samples in the same bucket. The fold has to add them up:
   * a `+ 1` literal in the conflict clause would record one, and duplicate
   * conflict targets in a single statement are rejected outright by Postgres.
   */
  it("adds up several samples for one bucket inside a single batch", async () => {
    const { analytics, sigil, post } = await setup();

    await post({
      vitals: [
        { path: "/batch", metric: "lcp", value: 900 },
        { path: "/batch", metric: "lcp", value: 950 },
        { path: "/batch", metric: "lcp", value: 999 },
        { path: "/batch", metric: "lcp", value: 5000 },
      ],
    });

    const rows = (await readVitals(analytics, sigil.id)).filter(
      (row) => row.path === "/batch",
    );
    const byBucket = new Map(rows.map((row) => [row.bucket, row.samples]));
    expect(byBucket.get(0)).toBe(3);
    expect(byBucket.get(5)).toBe(1);
  });

  /**
   * The same fold on the views side: several views of one path in a batch
   * must add up rather than count as one.
   */
  it("adds up repeated views of one path inside a single batch", async () => {
    const { analytics, sigil, post } = await setup();

    await post({
      views: [
        { path: "/dup" },
        { path: "/dup" },
        { path: "/dup" },
        { path: "/other" },
      ],
    });

    const rows = await readViews(analytics, sigil.id);
    const byPath = new Map(rows.map((row) => [row.path, row.count]));
    expect(byPath.get("/dup")).toBe(3);
    expect(byPath.get("/other")).toBe(1);
  });

  it("files an error into both the per-sigil group and the project inbox", async () => {
    const { probe, project, sigil, post } = await setup();

    await post({ errors: [anError({ count: 3 })] });
    await post({ errors: [anError({ count: 4 })] });

    // The per-app truth: how bad is it *here*.
    const groups = await probe.errorGroups.findMany({
      where: { sigilId: { eq: sigil.id } },
    });
    expect(groups).toHaveLength(1);
    expect(groups[0].count).toBe(7);

    // The project-wide editorial decision: one row, one status.
    const inbox = await probe.projectErrors.findMany({
      where: { projectId: { eq: project.id } },
    });
    expect(inbox).toHaveLength(1);
    expect(inbox[0].count).toBe(7);
    expect(inbox[0].sigilId).toBe(sigil.id);
    expect(inbox[0].status).toBe("open");
  });

  it("trusts a server group on arrival unless the project turned it off, and never a browser one (#Q4257)", async () => {
    const { probe, project, post } = await setup();
    const trusted = async (fingerprintOf: string) => {
      const rows = await probe.projectErrors.findMany({
        where: { projectId: { eq: project.id } },
      });
      return rows.find((row) => row.message === fingerprintOf)?.trustedAt;
    };

    await post({
      errors: [
        anError({
          origin: "server",
          message: "on, server",
          stack: "at a (s.ts:1)",
        }),
        anError({
          origin: "client",
          message: "on, client",
          stack: "at b (c.ts:1)",
        }),
      ],
    });
    expect(await trusted("on, server")).toBeDefined();
    expect(await trusted("on, client")).toBeUndefined();

    await probe.projects.updateById(project.id, { trustServerErrors: false });
    await post({
      errors: [
        anError({
          origin: "server",
          message: "off, server",
          stack: "at c (s.ts:2)",
        }),
      ],
    });
    expect(await trusted("off, server")).toBeUndefined();
    // Decides new groups only: the one trusted before stays trusted.
    expect(await trusted("on, server")).toBeDefined();
  });

  /**
   * The third write, and the one neither upsert can stand in for.
   *
   * Both tables above keep ONE row per fingerprint with a running total, so
   * neither can say when the occurrences happened. `sigil_errors` is
   * append-only and is what the App ▸ Errors chart reads (feedback #2085).
   */
  it("also records the occurrences as a series, split by origin", async () => {
    const { analytics, sigil, post } = await setup();

    await post({
      errors: [
        anError({ count: 3, name: "TypeError", origin: "client" }),
        anError({ count: 5, name: "DbError", origin: "server" }),
      ],
    });

    const result = await analytics.errors.query({
      since: "2000-01-01",
      where: { sigilId: { inArray: [sigil.id] } },
      groupBy: ["origin"],
      select: { count: "sum" },
    });
    const byOrigin = new Map(
      (result.rows as unknown as Array<{ origin: string; count: number }>).map(
        (row) => [row.origin, Number(row.count)],
      ),
    );

    expect(byOrigin.get("client")).toBe(3);
    expect(byOrigin.get("server")).toBe(5);
  });

  it("records nothing for a batch that carries no errors", async () => {
    const { analytics, sigil, post } = await setup();

    // The series must not gain a zero-count row for every view batch: the
    // chart reads this dataset directly, and a row per envelope would make
    // an app with no failures look like one reporting constantly.
    await post({ views: [{ path: "/home" }] });

    const result = await analytics.errors.query({
      since: "2000-01-01",
      where: { sigilId: { inArray: [sigil.id] } },
      select: { count: "sum" },
    });
    expect(Number(result.rows[0]?.count ?? 0)).toBe(0);
  });

  it("adds up two reports of one fingerprint inside a single batch", async () => {
    const { probe, project, sigil, post } = await setup();

    // A fingerprint is hashed from `name` + `stack`, so two reports that differ
    // only in `message` share one. That is ordinary input, and it is exactly
    // the case `upsertMany` refuses to be handed twice in one statement —
    // Postgres throws, SQLite silently applies them in sequence — so the batch
    // has to be folded before it is written.
    await post({
      errors: [
        anError({ count: 2, message: "first sighting" }),
        anError({ count: 3, message: "second sighting" }),
      ],
    });

    const groups = await probe.errorGroups.findMany({
      where: { sigilId: { eq: sigil.id } },
    });
    expect(groups).toHaveLength(1);
    expect(groups[0].count).toBe(5);
    // The first occurrence supplies the descriptive fields — the same
    // precedence a conflicting `set` gives an already-stored row, so a
    // fingerprint behaves the same whether its sibling arrived in this
    // envelope or an hour ago in another.
    expect(groups[0].message).toBe("first sighting");

    const inbox = await probe.projectErrors.findMany({
      where: { projectId: { eq: project.id } },
    });
    expect(inbox).toHaveLength(1);
    expect(inbox[0].count).toBe(5);
    expect(inbox[0].message).toBe("first sighting");
  });

  it("gives each fingerprint in a batch its own increment", async () => {
    const { probe, sigil, post } = await setup();

    const other = {
      name: "RangeError",
      stack: "RangeError: nope\n    at pay (app.iHryQ0pA.js:99:1)",
    };

    // File both first, so the second batch takes the *conflict* path — where
    // one `set` clause serves every row in the statement. A captured count
    // there applies one row's increment to all of them, which is why the
    // increment has to read `excluded`. Deliberately lopsided counts: equal
    // ones would pass under either reading.
    await post({
      errors: [anError({ count: 1 }), anError({ ...other, count: 1 })],
    });
    await post({
      errors: [anError({ count: 2 }), anError({ ...other, count: 40 })],
    });

    const groups = await probe.errorGroups.findMany({
      where: { sigilId: { eq: sigil.id } },
    });
    expect(groups.map((g) => g.count).sort((a, b) => a - b)).toEqual([3, 41]);
  });

  it("keeps two apps apart in the groups and together in the inbox", async () => {
    const { alepha, probe, project, post } = await setup();

    const tokens = alepha.inject(SigilTokenService);
    const staging = await tokens.mint(project.id);
    const other = await probe.sigils.create({
      projectId: project.id,
      name: "demo-staging",
      tokenHash: staging.hash,
      tokenPrefix: staging.prefix,
      kinds: ["errors"],
    });

    await post({ errors: [anError({ count: 2 })] });
    await post({ errors: [anError({ count: 5 })] }, staging.token);

    // Two budgets, because two apps.
    const groups = await probe.errorGroups.findMany({});
    expect(groups).toHaveLength(2);
    expect(groups.map((g) => g.count).sort((a, b) => a - b)).toEqual([2, 5]);

    // One triage decision, because one bug.
    const inbox = await probe.projectErrors.findMany({
      where: { projectId: { eq: project.id } },
    });
    expect(inbox).toHaveLength(1);
    expect(inbox[0].count).toBe(7);
    // Last reporter wins, which is what the inbox filter means by "sigil".
    expect(inbox[0].sigilId).toBe(other.id);
  });

  it("reopens a resolved bug its app reports again, on the same row", async () => {
    const { probe, project, post } = await setup();

    await post({ errors: [anError({ count: 2 })] });
    const [filed] = await probe.projectErrors.findMany({
      where: { projectId: { eq: project.id } },
    });
    await probe.projectErrors.updateById(filed.id, { status: "resolved" });

    // One row per project: a report after the resolve reopens that row rather
    // than forking a second one (#Q5198); see error-reopened.spec.ts.
    await post({ errors: [anError({ count: 3 })] });

    const rows = await probe.projectErrors.findMany({
      where: { projectId: { eq: project.id } },
    });
    expect(rows).toHaveLength(1);
    expect(rows[0].status).toBe("open");
    expect(rows[0].count).toBe(5);
  });

  it("drops a muted message before it reaches either table", async () => {
    const { alepha, probe, owner, project, sigil, post } = await setup();

    await alepha
      .inject(ProjectErrorRuleService)
      .create(project.id, "ResizeObserver", owner.id);

    await post({
      errors: [anError({ message: "ResizeObserver loop limit exceeded" })],
    });

    // Filtering on read would let a muted error keep growing both tables and
    // keep inflating every count.
    expect(
      await probe.errorGroups.findMany({
        where: { sigilId: { eq: sigil.id } },
      }),
    ).toHaveLength(0);
    expect(
      await probe.projectErrors.findMany({
        where: { projectId: { eq: project.id } },
      }),
    ).toHaveLength(0);
  });

  it("marks the sigil as seen even when every kind is switched off", async () => {
    const { probe, sigil, post } = await setup({ kinds: [] });

    expect(sigil.lastSeenAt).toBeUndefined();
    const res = await post({ views: [{ path: "/home" }] });
    expect(res.status).toBe(204);

    const after = await probe.sigils.findOne({
      where: { id: { eq: sigil.id } },
    });
    expect(after?.lastSeenAt).toBeTruthy();
  });

  describe("reported config", () => {
    const reported = {
      trackers: { views: true, errors: true, vitals: false },
      feedback: true,
      feedbackButton: "hidden",
      feedbackButtonExcludedPaths: ["/request"],
      reportOutsideProduction: false,
    };

    it("stores what the app said it is running, with its own timestamp", async () => {
      const { probe, sigil, post } = await setup();

      const res = await post({ views: [{ path: "/home" }], config: reported });
      expect(res.status).toBe(204);

      const after = await probe.sigils.findOne({
        where: { id: { eq: sigil.id } },
      });
      expect(after?.reportedConfig).toEqual(reported);
      expect(after?.reportedConfigAt).toBeTruthy();
    });

    /**
     * An older client sends nothing on every batch. Letting that erase what a
     * newer deploy reported would make the field flicker between known and
     * unknown depending on which process flushed last.
     */
    it("leaves a stored config alone when a batch carries none", async () => {
      const { probe, sigil, post } = await setup();

      await post({ views: [{ path: "/a" }], config: reported });
      await post({ views: [{ path: "/b" }] });

      const after = await probe.sigils.findOne({
        where: { id: { eq: sigil.id } },
      });
      expect(after?.reportedConfig).toEqual(reported);
    });

    it("reads as unknown for an app that has never reported one", async () => {
      const { probe, sigil, post } = await setup();

      await post({ views: [{ path: "/home" }] });

      const after = await probe.sigils.findOne({
        where: { id: { eq: sigil.id } },
      });
      // Absent, not an all-false object: "has not told us" and "off" are
      // different answers and the UI renders them differently.
      expect(after?.reportedConfig).toBeUndefined();
      expect(after?.reportedConfigAt).toBeUndefined();
    });

    /**
     * The whole point of storing it: what the app claims and what this sink
     * accepts, side by side, so a disagreement is visible. It must never
     * become an input to either.
     */
    it("never feeds the gates and never overwrites kinds", async () => {
      const { probe, service, sigil, post } = await setup({
        kinds: ["beacon"],
      });

      // The app claims every tracker is on. The sigil carries `beacon` alone.
      await post({
        vitals: [{ path: "/", metric: "lcp", value: 1200 }],
        errors: [anError()],
        config: {
          ...reported,
          trackers: { views: true, errors: true, vitals: true },
        },
      });

      const after = await probe.sigils.findOne({
        where: { id: { eq: sigil.id } },
      });
      expect(after?.kinds).toEqual(["beacon"]);

      const gates = await service.gatesFor(after ?? sigil);
      expect(gates.vitals).toBe(false);
      expect(gates.errors).toBe(false);
      // And the claim was stored anyway, which is what makes the disagreement
      // renderable rather than merely refused.
      expect(after?.reportedConfig?.trackers).toEqual({
        views: true,
        errors: true,
        vitals: true,
      });
    });

    /**
     * The shape `@alepha/lore` 0.32.0 forwarded once its host moved to a
     * framework whose `crypto.hash` is async: the proxy did not await it, so
     * `visitor` was a Promise and went on the wire as `{}` (#Q2683). The
     * refusal is right; what was wrong is that nobody could see it, because a
     * 4xx logs at debug and the sender's proxy is fail-open.
     */
    it("refuses an unawaited visitor hash and says why at warn", async () => {
      const { probe, sigil, post, logs } = await setup();

      const res = await post({
        views: [{ path: "/docs" }],
        country: "FR",
        visitor: {},
        device: "desktop",
      });
      expect(res.status).toBe(400);

      const refused = logs.logs.filter(
        (entry) =>
          entry.level === "WARN" &&
          String(entry.message).startsWith("Sigil batch refused"),
      );
      expect(refused).toHaveLength(1);
      expect(String(refused[0]?.message)).toContain("/visitor");

      const after = await probe.sigils.findOne({
        where: { id: { eq: sigil.id } },
      });
      expect(after?.lastSeenAt).toBeUndefined();
    });

    it("does not warn about an unknown token", async () => {
      const { post, logs } = await setup();

      const res = await post({ views: [{ path: "/" }] }, "sgl_unknown");
      expect(res.status).toBe(401);
      expect(
        logs.logs.some((entry) =>
          String(entry.message).startsWith("Sigil batch refused"),
        ),
      ).toBe(false);
    });

    it("refuses an unshaped config at the door, like every other field", async () => {
      const { probe, sigil, post } = await setup();

      const res = await post({
        views: [{ path: "/home" }],
        config: { trackers: { views: "yes" } },
      });
      // The ingest body is validated as a whole, and this field is no
      // exception: `errors[].origin` refuses an unknown value the same way.
      expect(res.status).toBe(400);

      const after = await probe.sigils.findOne({
        where: { id: { eq: sigil.id } },
      });
      expect(after?.reportedConfig).toBeUndefined();
      expect(after?.lastSeenAt).toBeUndefined();
    });

    /**
     * The forward-compatibility half of the rule above, and the reason a
     * strict schema here is not a trap: a newer client that adds a field does
     * not lose its telemetry to an older sink, because zod strips what it does
     * not know rather than refusing it. Only a CHANGED type would break, which
     * is a breaking change to the wire either way.
     */
    it("stores the roles per realm the app reported (#Q4594)", async () => {
      const { probe, sigil, post } = await setup();
      const roles = [
        { realm: "users", roles: [{ name: "admin" }, { name: "agent" }] },
        { realm: "citizens", roles: [{ name: "citizen", description: "A" }] },
      ];

      const res = await post({
        views: [{ path: "/home" }],
        config: { ...reported, roles },
      });
      expect(res.status).toBe(204);

      const after = await probe.sigils.findOne({
        where: { id: { eq: sigil.id } },
      });
      expect(after?.reportedConfig?.roles).toEqual(roles);
    });

    it("keeps the rest of the config when the role list is over a cap", async () => {
      const { probe, sigil, post } = await setup();

      const res = await post({
        views: [{ path: "/home" }],
        config: {
          ...reported,
          roles: [{ realm: "users", roles: [{ name: "x".repeat(65) }] }],
        },
      });
      expect(res.status).toBe(204);

      const after = await probe.sigils.findOne({
        where: { id: { eq: sigil.id } },
      });
      // Dropped alone: the trackers panel is not blanked by a role name.
      expect(after?.reportedConfig).toEqual(reported);
    });

    it("strips a field a newer client added rather than refusing the batch", async () => {
      const { probe, sigil, post } = await setup();

      const res = await post({
        views: [{ path: "/home" }],
        config: { ...reported, sampling: 0.25 },
      });
      expect(res.status).toBe(204);

      const after = await probe.sigils.findOne({
        where: { id: { eq: sigil.id } },
      });
      expect(after?.reportedConfig).toEqual(reported);
    });
  });

  it("gates errors, beacon and vitals on the sigil's kinds alone", async () => {
    // Apps tracking on and nothing else said about telemetry: under the rule
    // that preceded this, three retired project flags each had to be on too.
    const { service, sigil } = await setup({
      capabilities: [{ key: "ship", options: { track: true } }],
    });

    const gates = await service.gatesFor({
      ...sigil,
      kinds: ["errors", "beacon", "vitals"],
    });

    expect(gates.errors).toBe(true);
    expect(gates.views).toBe(true);
    expect(gates.vitals).toBe(true);
  });

  it("still requires the project to collect feedback", async () => {
    const { service, sigil } = await setup({
      capabilities: [{ key: "ship", options: { track: true } }],
    });

    const gates = await service.gatesFor({ ...sigil, kinds: ["feedback"] });

    // Support also gates the first-party /request form, which works with no
    // app enrolled at all - so it stays a project-level decision, and this is
    // the one place a capability reads another to NARROW what it does.
    expect(gates.feedback).toBe(false);
  });

  it("still requires Apps tracking", async () => {
    const { probe, project, service, sigil } = await setup();

    // Take Apps away and leave Support: the row is deleted, because absence
    // is how a capability is off.
    const apps = await probe.capabilities.findOne({
      where: { projectId: { eq: project.id }, key: { eq: "ship" } },
    });
    await probe.capabilities.deleteById(apps!.id);

    const gates = await service.gatesFor({
      ...sigil,
      kinds: ["errors", "beacon", "vitals", "feedback"],
    });

    expect(gates.errors).toBe(false);
    expect(gates.views).toBe(false);
    expect(gates.vitals).toBe(false);
    // Feedback too: Support is still on here, so this asserts the Apps
    // switch and not the other capability standing in for it.
    expect(gates.feedback).toBe(false);
  });
});

// #Q5314: a runtime rule violation is stored with its measure, and set apart
// from a crash.
describe("sigil ingest: runtime rule violations", () => {
  const aViolation = (measured: number) =>
    anError({
      name: "RuntimeViolation: db.slow-query",
      message: `${measured} ms over the limit of 100 ms`,
      stack: "Error\n    at load (projects.ts:12:3)",
      sourceUrl: "rule:db.slow-query GET /api/projects/:id",
      origin: "server",
      action: "db.slow-query GET /api/projects/:id select projects",
      route: "GET /api/projects/:id",
      violation: {
        rule: "db.slow-query",
        measured,
        limit: 100,
        unit: "ms",
        coldStart: false,
      },
    });

  it("stores a server report's violation, and keeps the newest measure", async () => {
    const { probe, post } = await setup();
    await post({ errors: [aViolation(420)] });
    await post({ errors: [aViolation(650)] });

    const rows = await probe.projectErrors.findMany({});
    expect(rows).toHaveLength(1);
    expect(rows[0].count).toBe(2);
    expect(rows[0].message).toBe("650 ms over the limit of 100 ms");
    expect(rows[0].violation).toEqual({
      rule: "db.slow-query",
      measured: 650,
      limit: 100,
      unit: "ms",
      coldStart: false,
    });
  });

  it("updates message on conflict for violations (including cold-start to warm) while preserving crash messages (#Q5492)", async () => {
    const { probe, post } = await setup();

    // Violation first reported on cold start, then warm with a new measure
    // across separate envelopes.
    const coldViolation = {
      ...aViolation(420),
      message: "420 ms over the limit of 200 ms (cold start)",
      violation: {
        rule: "db.slow-query",
        measured: 420,
        limit: 200,
        unit: "ms",
        coldStart: true,
      },
    };
    const warmViolation = aViolation(112);
    await post({ errors: [coldViolation] });
    await post({ errors: [warmViolation] });

    // Violation folded twice within a single envelope also takes the newest
    // measure and message.
    const batchedFirst = {
      ...aViolation(300),
      action: "db.repeated-query GET /api/items select items",
      message: "11 queries over the limit of 10 queries (cold start)",
      violation: {
        rule: "db.repeated-query",
        measured: 11,
        limit: 10,
        unit: "queries",
        coldStart: true,
      },
    };
    const batchedSecond = {
      ...batchedFirst,
      message: "15 queries over the limit of 10 queries",
      violation: {
        rule: "db.repeated-query",
        measured: 15,
        limit: 10,
        unit: "queries",
        coldStart: false,
      },
    };
    await post({ errors: [batchedFirst, batchedSecond] });

    // Non-violation crash keeps its original message across conflicts.
    const crashStack = "Error\n    at checkout (checkout.ts:42:5)";
    await post({
      errors: [
        anError({
          name: "TypeError",
          message: "initial crash message",
          stack: crashStack,
          origin: "server",
        }),
      ],
    });
    await post({
      errors: [
        anError({
          name: "TypeError",
          message: "later crash message",
          stack: crashStack,
          origin: "server",
        }),
      ],
    });

    const rows = await probe.projectErrors.findMany({});
    const slow = rows.find(
      (r) => r.action === "db.slow-query GET /api/projects/:id select projects",
    )!;
    expect(slow.message).toBe("112 ms over the limit of 100 ms");
    expect(slow.violation).toEqual({
      rule: "db.slow-query",
      measured: 112,
      limit: 100,
      unit: "ms",
      coldStart: false,
    });

    const repeated = rows.find(
      (r) => r.action === "db.repeated-query GET /api/items select items",
    )!;
    expect(repeated.count).toBe(2);
    expect(repeated.message).toBe("15 queries over the limit of 10 queries");
    expect(repeated.violation?.coldStart).toBe(false);

    const crash = rows.find((r) => r.name === "TypeError")!;
    expect(crash.count).toBe(2);
    expect(crash.message).toBe("initial crash message");
    expect(crash.violation).toBeUndefined();
  });

  it("updates route alongside violation and message for multi-flight loop.blocked (and clears when absent) while preserving crash routes (#Q5542)", async () => {
    const { probe, post } = await setup();

    const loopBlocked = (measured: number, route?: string) => ({
      name: "RuntimeViolation: loop.blocked",
      message: `${measured} ms over the limit of 250 ms`,
      stack: "",
      sourceUrl: "rule:loop.blocked",
      origin: "server" as const,
      action: "loop.blocked",
      ...(route ? { route } : {}),
      violation: {
        rule: "loop.blocked",
        measured,
        limit: 250,
        unit: "ms",
        coldStart: false,
      },
    });

    // Across separate envelopes: route updates to newest suspects.
    await post({
      errors: [loopBlocked(310, "GET /api/getReleaseContents/:id")],
    });
    await post({
      errors: [loopBlocked(420, "POST /api/deploy, job:reconcile")],
    });

    let rows = await probe.projectErrors.findMany({});
    let blocked = rows.find((r) => r.action === "loop.blocked")!;
    expect(blocked.count).toBe(2);
    expect(blocked.route).toBe("POST /api/deploy, job:reconcile");
    expect(blocked.message).toBe("420 ms over the limit of 250 ms");

    // Within a single envelope (foldByFingerprint): newest suspects win.
    await post({
      errors: [
        loopBlocked(450, "GET /api/mid"),
        loopBlocked(510, "POST /api/latest, GET /api/other"),
      ],
    });
    rows = await probe.projectErrors.findMany({});
    blocked = rows.find((r) => r.action === "loop.blocked")!;
    expect(blocked.count).toBe(4);
    expect(blocked.route).toBe("POST /api/latest, GET /api/other");

    // Newer hit with no suspects (inFlight === 0) clears route on conflict.
    await post({ errors: [loopBlocked(600)] });
    rows = await probe.projectErrors.findMany({});
    blocked = rows.find((r) => r.action === "loop.blocked")!;
    expect(blocked.count).toBe(5);
    expect(blocked.route).toBeUndefined();

    // Non-violation crash preserves its original route both across envelopes
    // and within a single envelope.
    const crashStack = "Error\n    at renderPage (page.ts:12:3)";
    await post({
      errors: [
        anError({
          name: "RangeError",
          message: "first crash",
          stack: crashStack,
          origin: "server",
          route: "GET /api/first-route",
        }),
        anError({
          name: "RangeError",
          message: "folded crash",
          stack: crashStack,
          origin: "server",
          route: "POST /api/folded-route",
        }),
      ],
    });
    await post({
      errors: [
        anError({
          name: "RangeError",
          message: "later crash",
          stack: crashStack,
          origin: "server",
          route: "POST /api/later-route",
        }),
      ],
    });

    rows = await probe.projectErrors.findMany({});
    const crash = rows.find((r) => r.name === "RangeError")!;
    expect(crash.count).toBe(3);
    expect(crash.route).toBe("GET /api/first-route");
  });

  it("stores the newest stack of a violation with its measure, on a resolved error too, while a crash keeps its first (#Q6064)", async () => {
    const { probe, post } = await setup();
    const from = (measured: number, stack: string) => ({
      ...aViolation(measured),
      stack,
    });
    const stored = async () => {
      const rows = await probe.projectErrors.findMany({});
      return {
        slow: rows.find((row) => row.action?.startsWith("db.slow-query"))!,
        crash: rows.find((row) => row.name === "TypeError")!,
      };
    };

    // Across envelopes, on an error resolved in between.
    await post({
      errors: [from(420, "Error\n    at listWithStats (a.ts:1:1)")],
    });
    const first = (await stored()).slow;
    await probe.projectErrors.updateById(first.id, {
      status: "resolved",
      resolvedAt: "2026-01-01T00:00:00.000Z",
    });
    await post({ errors: [from(650, "Error\n    at contentsOf (b.ts:2:2)")] });
    let { slow } = await stored();
    expect(slow.id).toBe(first.id);
    expect(slow.status).toBe("open");
    expect(slow.message).toBe("650 ms over the limit of 100 ms");
    expect(slow.stack).toBe("Error\n    at contentsOf (b.ts:2:2)");

    // Within one envelope.
    await post({
      errors: [
        from(700, "Error\n    at mid (c.ts:3:3)"),
        from(800, "Error\n    at latest (d.ts:4:4)"),
      ],
    });
    ({ slow } = await stored());
    expect(slow.count).toBe(4);
    expect(slow.stack).toBe("Error\n    at latest (d.ts:4:4)");

    // A report with no stack leaves none beside its measure.
    await post({ errors: [from(900, "")] });
    ({ slow } = await stored());
    expect(slow.message).toBe("900 ms over the limit of 100 ms");
    expect(slow.stack ?? "").toBe("");

    // A crash is grouped by its throw site: two stacks that differ by a line
    // number share one row, which keeps the first, reopened or not.
    const crashAt = (line: number) =>
      anError({
        name: "TypeError",
        message: "boom",
        stack: `Error\n    at checkout (checkout.ts:${line}:5)`,
        origin: "server",
      });
    await post({ errors: [crashAt(42), crashAt(43)] });
    const crash = (await stored()).crash;
    await probe.projectErrors.updateById(crash.id, {
      status: "resolved",
      resolvedAt: "2026-01-01T00:00:00.000Z",
    });
    await post({ errors: [crashAt(44)] });
    const reopened = (await stored()).crash;
    expect(reopened.id).toBe(crash.id);
    expect(reopened.count).toBe(3);
    expect(reopened.status).toBe("open");
    expect(reopened.stack).toContain("checkout.ts:42:5");
  });

  it("drops a violation a browser report claims", async () => {
    const { probe, post } = await setup();
    await post({
      errors: [{ ...aViolation(420), origin: "client" }],
    });
    const [row] = await probe.projectErrors.findMany({});
    expect(row.violation).toBeUndefined();
  });

  it("accepts allowlisted browser violations, strips client context, and keeps awaitingTrust (#Q5384)", async () => {
    const { probe, post } = await setup();
    await post({
      errors: [
        anError({
          name: "RuntimeViolation: ui.slow-interaction",
          message: "320 ms over the limit of 200 ms",
          stack: "",
          sourceUrl: "rule:ui.slow-interaction /projects/:id",
          origin: "client",
          action: "ui.slow-interaction /projects/:id",
          route: "/projects/:id",
          context: { projectSlug: "should-strip" },
          violation: {
            rule: "ui.slow-interaction",
            measured: 320,
            limit: 200,
            unit: "ms",
            coldStart: false,
          },
        }),
      ],
    });
    const [row] = await probe.projectErrors.findMany({});
    expect(row.origin).toBe("client");
    expect(row.trustedAt).toBeUndefined();
    expect(row.context).toBeUndefined();
    expect(row.violation).toEqual({
      rule: "ui.slow-interaction",
      measured: 320,
      limit: 200,
      unit: "ms",
      coldStart: false,
    });
  });
});
