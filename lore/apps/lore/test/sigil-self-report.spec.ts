import { AlephaSigil, SigilSinkProvider } from "@alepha/lore/sigil";
import { projectCapabilities, projects } from "@lore/core/schemas";
import { DeployAnalytics, LoreShipApi } from "@lore/ship/api";
import { sigils } from "@lore/ship/schemas";
import { Alepha, type RuntimeViolation, RuntimeRulesProvider } from "alepha";
import { AlephaApiUsers, UserService } from "alepha/api/users";
import { CryptoProvider } from "alepha/crypto";
import { DateTimeProvider } from "alepha/datetime";
import { AlephaEmail } from "alepha/email";
import { $repository, AlephaOrm, ormRulesOptions } from "alepha/orm";
import { AlephaSecurity } from "alepha/security";
import { $route, AlephaServer, ServerProvider } from "alepha/server";
import { AlephaFake } from "alepha/testing/faker";
import { describe, expect, it } from "vitest";

import { LoreSigilSinkProvider } from "../src/providers/LoreSigilSinkProvider.ts";

/**
 * Lore dogfooding its own sigil.
 *
 * `sink` points at a host that does not resolve, on purpose. That is the
 * assertion: every test here would fail if the provider reached for the
 * network, because there is nothing at the other end. Rows landing anyway is
 * the proof that the substitution answered in process.
 *
 * It matters that this is provable rather than assumed. Both call sites in the
 * base provider are fail-open, so a version that silently fell back to HTTP
 * would report nothing and say nothing — which is exactly the state the first
 * attempt at dogfooding was deleted in.
 */

class Probe {
  projects = $repository(projects);
  capabilities = $repository(projectCapabilities);
  sigils = $repository(sigils);
}

/**
 * Views, read back through the `$analytics()` dataset that is now the only
 * write `SigilIngestService.absorbViews` makes — see that method's doc.
 */
const readVitals = async (analytics: DeployAnalytics, sigilId: string) => {
  const result = await analytics.vitals.query({
    since: "2000-01-01",
    where: { sigilId: { inArray: [sigilId] } },
    groupBy: ["hour", "metric", "path", "bucket"],
    select: { samples: "sum" },
  });
  return result.rows as unknown as Array<Record<string, unknown>>;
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

/**
 * Names `lore`, the slug of the fixture project below, because that is what a
 * real key does: the token carries the project it reports into, so a fixture
 * whose key named something else would exercise a state the sink cannot mint.
 */
const KEY = "sg_lore_fixed_secret_for_the_test";

/**
 * Every project flag that still means something.
 *
 * Only the two capabilities the ingest gate reads: `apps` with `track` on
 * (what `features.sigils` used to be) and `plan.feedback` (which the `feedback`
 * kind additionally needs). Work and Knowledge would suggest the gate
 * consults them - it consults these two and the sigil's own `kinds`.
 */
const allOn: Array<{
  key: "ship" | "plan";
  options: Record<string, boolean>;
}> = [
  { key: "ship", options: { track: true } },
  { key: "plan", options: { feedback: true } },
];

const setup = async (
  over: {
    capabilities?: Array<{ key: string; options: Record<string, boolean> }>;
    key?: string;
    kinds?: string[];
  } = {},
) => {
  const alepha = Alepha.create({
    env: {
      LOG_LEVEL: "silent",
      SERVER_PORT: 0,
      SERVER_HOST: "127.0.0.1",
      DATABASE_URL: ":memory:",
      PUBLIC_URL: "https://lore.test",
      // Unresolvable by construction — see the file comment.
      SIGIL_SINK: "https://sink.invalid",
      SIGIL_KEY: over.key ?? KEY,
      /*
       * A key alone no longer authorises reporting: outside production the
       * sink provider captures locally and sends nothing, so that a developer
       * refreshing a page stops counting as traffic on the project's own
       * dashboard. This container is testing the delivery path itself, so it
       * says so - rather than pretending to be production, which would move
       * everything else in Lore too.
       */
      SIGIL_CONFIG: JSON.stringify({ reportOutsideProduction: true }),
    },
  });

  alepha.with(AlephaOrm);
  alepha.with(AlephaServer);
  alepha.with(AlephaSecurity);
  alepha.with(AlephaEmail);
  alepha.with(AlephaApiUsers);
  alepha.with(AlephaFake);
  alepha.with(LoreShipApi);
  alepha.with({ provide: SigilSinkProvider, use: LoreSigilSinkProvider });

  const probe = alepha.inject(Probe);
  const analytics = alepha.inject(DeployAnalytics);
  const crypto = alepha.inject(CryptoProvider);
  const users = alepha.inject(UserService);
  const sink = alepha.inject(SigilSinkProvider);
  await alepha.start();

  const owner = await users.createUser({ username: "owner" });
  const project = await probe.projects.create({
    title: "Lore",
    createdBy: owner.id,
  });

  for (const capability of over.capabilities ?? allOn) {
    await probe.capabilities.create({
      projectId: project.id,
      key: capability.key as never,
      options: capability.options,
    });
  }

  // The row is written with the hash of a token we chose, rather than minting
  // one, because `SIGIL_KEY` has to be known before the container boots and
  // `mint()` is random. `verify` looks a sigil up BY hash, so this is the same
  // credential path a real token takes — not a bypass of it.
  const sigil = await probe.sigils.create({
    projectId: project.id,
    name: "lore",
    tokenHash: await crypto.hash(KEY),
    tokenPrefix: KEY.slice(0, 10),
    kinds: over.kinds ?? ["beacon", "vitals", "errors", "feedback"],
  });

  return { alepha, probe, analytics, project, sigil, sink };
};

describe("Lore reports to Lore", () => {
  it("should write a batch straight into its own tables, with no sink reachable", async () => {
    const { analytics, sigil, sink } = await setup();

    await sink.ingest({ views: [{ path: "/dogfood" }] }, {});
    await sink.flush();

    const rows = await readViews(analytics, sigil.id);
    expect(rows).toHaveLength(1);
    expect(rows[0].path).toBe("/dogfood");
  });

  it("should stamp its own lastSeenAt, so the sigil list does not call it silent", async () => {
    // `lastSeenAt` is what tells an owner an app is reporting at all.
    // Left unstamped, Lore would show as never having sent anything while
    // filling its own tables — the one reading the column exists to prevent.
    const { probe, sigil, sink } = await setup();

    await sink.ingest({ views: [{ path: "/dogfood" }] }, {});
    await sink.flush();

    expect((await probe.sigils.findById(sigil.id))?.lastSeenAt).toBeTruthy();
  });

  it("should discard a kind the sigil withholds, on arrival", async () => {
    // The sender's appetite is its own `SIGIL_CONFIG`; this asserts the other
    // half — what the sink keeps. Beacon is withheld via the sigil's kinds, so
    // a view arriving anyway is dropped here rather than trusted.
    const { analytics, sigil, sink } = await setup({
      kinds: ["vitals", "errors", "feedback"],
    });

    await sink.ingest({
      views: [{ path: "/home", ts: 1 }],
      vitals: [{ path: "/home", metric: "lcp", value: 900, ts: 1 }],
    });
    await sink.flush();

    expect(await readViews(analytics, sigil.id)).toHaveLength(0);
    expect(await readVitals(analytics, sigil.id)).toHaveLength(1);
  });

  it("should honour a switched-off project by writing nothing", async () => {
    // Apps off entirely: an option of a capability that is not there reads
    // false, so `track` is off without anyone having to store a `false`.
    const { analytics, sigil, sink } = await setup({
      capabilities: [{ key: "plan", options: { feedback: true } }],
    });

    await sink.ingest({ views: [{ path: "/dogfood" }] }, {});
    await sink.flush();

    expect(await readViews(analytics, sigil.id)).toHaveLength(0);
  });

  it("should drop the batch rather than throw when SIGIL_KEY names no sigil", async () => {
    /*
      A revoked or mistyped key must degrade the way an unreachable sink does —
      a warning and a lost batch — never an exception escaping into the request
      that happened to trigger the flush. The app is working; its observer is
      not.
    */
    const { analytics, sigil, sink } = await setup({
      key: "sg_not_a_real_token",
    });

    await sink.ingest({ views: [{ path: "/dogfood" }] }, {});
    await expect(sink.flush()).resolves.toBeUndefined();

    expect(await readViews(analytics, sigil.id)).toHaveLength(0);
  });

  it("should isolate in-process flush from a triggering POST request RuntimeUnit with zero security.open-write violations (#Q5539)", async () => {
    class TriggerController {
      trigger = $route({
        method: "POST",
        path: "/api/test-trigger",
        handler: () => "ok",
      });
    }

    const alepha = Alepha.create({
      env: {
        LOG_LEVEL: "silent",
        SERVER_PORT: 0,
        SERVER_HOST: "127.0.0.1",
        DATABASE_URL: ":memory:",
        PUBLIC_URL: "https://lore.test",
        SIGIL_SINK: "https://sink.invalid",
        SIGIL_KEY: KEY,
        SIGIL_CONFIG: JSON.stringify({ reportOutsideProduction: true }),
      },
    });

    alepha.with(AlephaOrm);
    alepha.with(AlephaServer);
    alepha.with(AlephaSecurity);
    alepha.with(AlephaEmail);
    alepha.with(AlephaApiUsers);
    alepha.with(AlephaFake);
    alepha.with(LoreShipApi);
    alepha.with({ provide: SigilSinkProvider, use: LoreSigilSinkProvider });
    alepha.with(AlephaSigil);
    alepha.with(TriggerController);

    // Lower db.too-many-queries to 1 so any ORM query attributed to the triggering
    // POST request unit would fire a db.too-many-queries violation under that route.
    alepha.store.mut(ormRulesOptions, (current) => ({
      ...current,
      "db.too-many-queries": {
        ...current["db.too-many-queries"],
        enabled: true,
        limit: 1,
        coldStartLimit: 1,
      },
    }));

    const probe = alepha.inject(Probe);
    const analytics = alepha.inject(DeployAnalytics);
    const crypto = alepha.inject(CryptoProvider);
    const users = alepha.inject(UserService);
    const sink = alepha.inject(SigilSinkProvider);
    const server = alepha.inject(ServerProvider);
    const dateTime = alepha.inject(DateTimeProvider);

    const violations: RuntimeViolation[] = [];
    alepha.events.on("runtime:rule:violated", (v) => {
      violations.push(v);
    });

    await alepha.start();

    const owner = await users.createUser({ username: "owner" });
    const project = await probe.projects.create({
      title: "Lore",
      createdBy: owner.id,
    });
    for (const capability of allOn) {
      await probe.capabilities.create({
        projectId: project.id,
        key: capability.key as never,
        options: capability.options,
      });
    }
    const sigil = await probe.sigils.create({
      projectId: project.id,
      name: "lore",
      tokenHash: await crypto.hash(KEY),
      tokenPrefix: KEY.slice(0, 10),
      kinds: ["beacon", "vitals", "errors", "feedback"],
    });

    // Queue an earlier event and advance past the 10 s flush window so the next
    // POST request triggers `sink.flush()` inside `server:response:after`.
    await sink.ingest({ views: [{ path: "/before-post" }] }, {});
    await dateTime.travel(11, "seconds");

    violations.length = 0;

    const res = await fetch(`${server.hostname}/api/test-trigger`, {
      method: "POST",
    });
    expect(res.status).toBe(200);

    // Proof the flush actually ran in process during the POST request.
    const views = await readViews(analytics, sigil.id);
    expect(views).toHaveLength(1);
    expect(views[0].path).toBe("/before-post");
    expect((await probe.sigils.findById(sigil.id))?.lastSeenAt).toBeTruthy();

    // Zero security.open-write violations anywhere.
    expect(
      violations.filter((v) => v.rule === "security.open-write"),
    ).toHaveLength(0);

    // No violation from absorb() may be attributed to the triggering POST route.
    expect(
      violations.filter((v) => v.route === "/api/test-trigger"),
    ).toHaveLength(0);

    await alepha.stop();
  });

  it("should authorize self-ingest writes even when deliver() is called inside a POST request RuntimeUnit (#Q5539)", async () => {
    class DirectDeliverSink extends LoreSigilSinkProvider {
      public testDeliver(
        payload: Parameters<LoreSigilSinkProvider["deliver"]>[0],
      ) {
        return this.deliver(payload);
      }
    }

    const alepha = Alepha.create({
      env: {
        LOG_LEVEL: "silent",
        SERVER_PORT: 0,
        SERVER_HOST: "127.0.0.1",
        DATABASE_URL: ":memory:",
        PUBLIC_URL: "https://lore.test",
        SIGIL_SINK: "https://sink.invalid",
        SIGIL_KEY: KEY,
        SIGIL_CONFIG: JSON.stringify({ reportOutsideProduction: true }),
      },
    });

    alepha.with(AlephaOrm);
    alepha.with(AlephaServer);
    alepha.with(AlephaSecurity);
    alepha.with(AlephaEmail);
    alepha.with(AlephaApiUsers);
    alepha.with(AlephaFake);
    alepha.with(LoreShipApi);
    alepha.with({ provide: SigilSinkProvider, use: DirectDeliverSink });

    const probe = alepha.inject(Probe);
    const analytics = alepha.inject(DeployAnalytics);
    const crypto = alepha.inject(CryptoProvider);
    const users = alepha.inject(UserService);
    const sink = alepha.inject(SigilSinkProvider) as DirectDeliverSink;
    const runtimeRules = alepha.inject(RuntimeRulesProvider);

    const violations: RuntimeViolation[] = [];
    alepha.events.on("runtime:rule:violated", (v) => {
      violations.push(v);
    });

    await alepha.start();

    const owner = await users.createUser({ username: "owner" });
    const project = await probe.projects.create({
      title: "Lore",
      createdBy: owner.id,
    });
    for (const capability of allOn) {
      await probe.capabilities.create({
        projectId: project.id,
        key: capability.key as never,
        options: capability.options,
      });
    }
    const sigil = await probe.sigils.create({
      projectId: project.id,
      name: "lore",
      tokenHash: await crypto.hash(KEY),
      tokenPrefix: KEY.slice(0, 10),
      kinds: ["beacon", "vitals", "errors", "feedback"],
    });

    violations.length = 0;

    // Defense-in-depth: even inside a POST request unit with no outer auth,
    // deliver() establishes authorized context after verifying SIGIL_KEY.
    await runtimeRules.runUnit(
      { kind: "request", route: "/api/post-direct" },
      async () => {
        const unit = runtimeRules.currentUnit();
        if (unit) unit.method = "POST";
        await sink.testDeliver({ views: [{ path: "/direct-post" }] });
      },
    );

    expect(await readViews(analytics, sigil.id)).toHaveLength(1);
    expect(
      violations.filter((v) => v.rule === "security.open-write"),
    ).toHaveLength(0);

    await alepha.stop();
  });
});
