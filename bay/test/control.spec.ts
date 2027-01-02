import { describe, expect, it } from "bun:test";
import { mkdtemp, rename, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Alepha } from "alepha";

import { ControlClient, ControlError } from "../src/control/ControlClient.ts";
import { ControlRefusal, ControlServer } from "../src/control/ControlServer.ts";
import type { BayPathSet } from "../src/core/BayPaths.ts";
import { Ledger } from "../src/daemon/Ledger.ts";
import { LedgerBusy } from "../src/errors/BayErrors.ts";
import { AlephaBayDaemon } from "../src/modules/AlephaBayDaemon.ts";
import {
  CONTROL_ROUTES,
  appDeployRequestSchema,
  appRestoreRequestSchema,
  stackLogsRequestSchema,
  targetHealthSchema,
} from "../src/schemas/controlSchema.ts";

async function paths(): Promise<BayPathSet> {
  const dir = await mkdtemp(join(tmpdir(), "bay-ctl-"));
  return {
    mode: "user",
    config: join(dir, "config.json"),
    state: join(dir, "state.json"),
    socket: join(dir, "run", "control.sock"),
    pidFile: join(dir, "run", "bay.pid"),
    dataDir: dir,
  };
}

/**
 * Answers the liveness probe. A module that registers its own status route
 * may already be known to the container (Bun shares modules between spec
 * files, and the order differs between runs), and its route answers as well.
 */
function serveStatus(server: ControlServer): void {
  try {
    server.route("GET", "/v1/status", () => ({}));
  } catch (error) {
    if (!String(error).includes("twice")) throw error;
  }
}

describe("control socket", () => {
  it("serves routes over a 0600 socket in user mode", async () => {
    const alepha = Alepha.create();
    const server = alepha.inject(ControlServer);
    const client = alepha.inject(ControlClient);
    const where = await paths();
    serveStatus(server);
    server.route("GET", "/v1/version", () => ({ version: "1.2.3" }));
    server.route("POST", "/v1/echo", ({ body }) => ({ got: body }));
    server.route("POST", "/v1/refuse", () => {
      throw new ControlRefusal({ status: 409 }, { message: "busy, try later" });
    });
    await server.start(where);
    try {
      expect((await stat(where.socket)).mode & 0o777).toBe(0o600);
      expect(await client.alive(where.socket)).toBe(true);
      expect(await client.request(where.socket, "GET", "/v1/version")).toEqual({
        version: "1.2.3",
      });
      expect(
        await client.request(where.socket, "POST", "/v1/echo", { a: 1 }),
      ).toEqual({ got: { a: 1 } });
      const refused = client.request(where.socket, "POST", "/v1/refuse");
      await expect(refused).rejects.toBeInstanceOf(ControlError);
      await expect(refused).rejects.toThrow("busy, try later");
      await expect(
        client.request(where.socket, "GET", "/nope"),
      ).rejects.toThrow("no route");
    } finally {
      await server.stop();
      await rm(where.dataDir, { recursive: true, force: true });
    }
  });

  // 14 seconds for real: Bun checks its 10 second default every 4 seconds.
  it("answers a request that takes longer than 10 seconds, with or without a body (#Q6879)", async () => {
    const alepha = Alepha.create();
    const server = alepha.inject(ControlServer);
    const client = alepha.inject(ControlClient);
    const where = await paths();
    serveStatus(server);
    const slow = async () => {
      await Bun.sleep(14_000);
      return { done: true };
    };
    server.route("GET", "/v1/slow", slow);
    server.route("POST", "/v1/slow", slow);
    await server.start(where);
    try {
      expect(
        await Promise.all([
          client.request(where.socket, "GET", "/v1/slow"),
          client.request(where.socket, "POST", "/v1/slow"),
          client.request(where.socket, "POST", "/v1/slow", { a: 1 }),
        ]),
      ).toEqual([{ done: true }, { done: true }, { done: true }]);
    } finally {
      await server.stop();
      await rm(where.dataDir, { recursive: true, force: true });
    }
  }, 30_000);

  it("stops within a fixed time when a handler does not finish (#Q6888)", async () => {
    const alepha = Alepha.create();
    const server = alepha.inject(ControlServer);
    const client = alepha.inject(ControlClient);
    const where = await paths();
    const quick = Promise.withResolvers<unknown>();
    server.route("POST", "/v1/never", () => new Promise(() => {}));
    server.route("POST", "/v1/quick", () => quick.promise);
    await server.start(where);
    try {
      const never = client
        .request(where.socket, "POST", "/v1/never")
        .catch((error) => error);
      const answered = client.request(where.socket, "POST", "/v1/quick");
      await Bun.sleep(50);
      const startedAt = performance.now();
      const stopped = server.stop();
      setTimeout(() => quick.resolve({ done: true }), 200);
      expect(await answered).toEqual({ done: true });
      await stopped;
      expect(performance.now() - startedAt).toBeLessThan(
        ControlServer.DRAIN_MILLIS + 5_000,
      );
      expect(await never).toBeInstanceOf(Error);
    } finally {
      await rm(where.dataDir, { recursive: true, force: true });
    }
  });

  it("refuses to start over a live Bay, and replaces a stale socket", async () => {
    const where = await paths();
    const first = Alepha.create().inject(ControlServer);
    serveStatus(first);
    await first.start(where);
    try {
      const second = Alepha.create().inject(ControlServer);
      await expect(second.start(where)).rejects.toThrow(
        "another Bay already answers",
      );
    } finally {
      await first.stop();
    }
    // The first one is gone: a socket file left behind is no obstacle.
    const third = Alepha.create().inject(ControlServer);
    serveStatus(third);
    await third.start(where);
    await third.stop();
    await rm(where.dataDir, { recursive: true, force: true });
  });

  it("refuses a route registered twice", () => {
    const server = Alepha.create().inject(ControlServer);
    server.route("GET", "/v1/a", () => ({}));
    expect(() => server.route("GET", "/v1/a", () => ({}))).toThrow("twice");
  });
});

describe("control client errors", () => {
  it("says no Bay answers when the socket is missing", async () => {
    const p = await paths();
    try {
      await Alepha.create()
        .inject(ControlClient)
        .request(p.socket, "GET", "/v1/status");
      throw new Error("expected a refusal");
    } catch (error) {
      expect(error).toBeInstanceOf(ControlError);
      expect((error as ControlError).data.status).toBe(503);
      expect((error as Error).message).toBe(
        `no Bay answers at ${p.socket}: no such file or directory (is it running? BAY_SOCKET names another)`,
      );
    } finally {
      await rm(p.dataDir, { recursive: true, force: true });
    }
  });
});

describe("a request that meets an upgrade (#Q6586)", () => {
  const create = async () => {
    const where = await paths();
    const alepha = Alepha.create();
    const ledger = alepha.inject(Ledger);
    const seen: unknown[] = [];
    const serve = async (run: () => unknown = () => ({ done: true })) => {
      const server = Alepha.create().inject(ControlServer);
      serveStatus(server);
      server.route("POST", "/v1/work", ({ body }) => {
        seen.push(body);
        return ledger.run("deploy web/production", async () => run());
      });
      await server.start(where);
      return server;
    };
    const client = Alepha.create().inject(ControlClient);
    client.retryMillis = 20;
    const said: string[] = [];
    (client as unknown as { out: unknown }).out = {
      error: (text: string) => said.push(text),
    };
    const send = () =>
      client.requestWaiting(where.socket, "POST", "/v1/work", { a: 1 });
    return { where, ledger, seen, serve, client, said, send };
  };

  it("is sent again until it is taken, and says once that it waits", async () => {
    const ctx = await create();
    const server = await ctx.serve();
    try {
      ctx.ledger.freeze();
      const answer = ctx.send();
      await Bun.sleep(120);
      expect(ctx.seen.length).toBeGreaterThan(2);
      ctx.ledger.unfreeze();
      expect(await answer).toEqual({ done: true });
      expect(ctx.said).toHaveLength(1);
      expect(ctx.seen.every((body) => (body as { a: number }).a === 1)).toBe(
        true,
      );
    } finally {
      await server.stop();
      await rm(ctx.where.dataDir, { recursive: true, force: true });
    }
  });

  for (const stale of [false, true]) {
    it(`waits while the socket is ${stale ? "there with nobody behind it" : "gone"}, then reaches the next Bay`, async () => {
      const ctx = await create();
      const old = await ctx.serve();
      ctx.ledger.freeze();
      const answer = ctx.send();
      await Bun.sleep(60);
      await old.stop();
      if (stale) {
        // What a Bay that was killed leaves: a socket file and no listener. It
        // listens on another path, renamed once it is dead: the client sends
        // all along, and one it took would fail as it dies (#Q6943).
        const elsewhere = `${ctx.where.socket}.dead`;
        const killed = Bun.spawn([
          process.execPath,
          "-e",
          `Bun.serve({ unix: ${JSON.stringify(elsewhere)}, fetch: () => new Response() }); process.kill(process.pid, "SIGKILL");`,
        ]);
        await killed.exited;
        await rename(elsewhere, ctx.where.socket);
        expect((await stat(ctx.where.socket)).isSocket()).toBe(true);
      }
      await Bun.sleep(100);
      ctx.ledger.unfreeze();
      const before = ctx.seen.length;
      const next = await ctx.serve();
      try {
        expect(await answer).toEqual({ done: true });
        expect(ctx.seen.length).toBe(before + 1);
      } finally {
        await next.stop();
        await rm(ctx.where.dataDir, { recursive: true, force: true });
      }
    });
  }

  it("gets its refusal when it is in flight as the old Bay stops (#Q6888)", async () => {
    const ctx = await create();
    ctx.client.retryMillis = 1;
    try {
      let server = await ctx.serve();
      for (let i = 0; i < 50; i++) {
        ctx.ledger.freeze();
        const answer = ctx.send();
        await Bun.sleep(10 + (i % 3));
        await server.stop();
        ctx.ledger.unfreeze();
        server = await ctx.serve();
        expect(await answer).toEqual({ done: true });
      }
      await server.stop();
    } finally {
      await rm(ctx.where.dataDir, { recursive: true, force: true });
    }
  }, 30_000);

  it("gives up with the refusal once the time is over", async () => {
    const ctx = await create();
    const server = await ctx.serve();
    ctx.client.waitMillis = 80;
    try {
      ctx.ledger.freeze();
      await expect(ctx.send()).rejects.toThrow("handing over to a new version");
      expect(ctx.seen.length).toBeGreaterThan(1);
    } finally {
      await server.stop();
      await rm(ctx.where.dataDir, { recursive: true, force: true });
    }
  });

  it("sends nothing twice on any other failure", async () => {
    const ctx = await create();
    // Never reachable: at once, as before.
    await expect(ctx.send()).rejects.toThrow("no Bay answers");
    // Busy with work of its own, a 503 as well.
    let server = await ctx.serve(() => {
      throw new LedgerBusy("Bay cannot upgrade while this is running");
    });
    await expect(ctx.send()).rejects.toThrow("while this is running");
    await server.stop();
    server = await ctx.serve(() => {
      throw new Error("the deploy failed halfway");
    });
    await expect(ctx.send()).rejects.toThrow("failed halfway");
    await server.stop();
    expect(ctx.seen).toHaveLength(2);
    expect(ctx.said).toEqual([]);
    await rm(ctx.where.dataDir, { recursive: true, force: true });
  });
});

describe("control route contracts (#Q5450)", () => {
  it("covers all 48 daemon control-socket routes with zero drift", async () => {
    const alepha = Alepha.create().with(AlephaBayDaemon);
    const server = alepha.inject(ControlServer);
    await alepha.start();
    try {
      const schemaRoutes = Object.keys(CONTROL_ROUTES).sort();
      expect(schemaRoutes.length).toBe(48);
      expect(server.registeredRoutes()).toEqual(schemaRoutes);
    } finally {
      await alepha.stop();
    }
  });

  it("validates incoming request payloads at the socket boundary and returns 400", async () => {
    const alepha = Alepha.create();
    const server = alepha.inject(ControlServer);
    const client = alepha.inject(ControlClient);
    const where = await paths();
    serveStatus(server);
    server.route("POST", "/v1/upgrade", ({ body }) => ({
      outcome: "current",
      got: body.version,
    }));
    server.route("POST", "/v1/apps/deploy", ({ body }) => ({
      key: "image" in body ? `${body.name}/${body.env}` : `app/${body.env}`,
      release: "r1",
    }));
    server.route("POST", "/v1/apps/restore", ({ body }) =>
      body.dismiss ? { dismissed: true } : { key: "k1", dryRun: body.dryRun },
    );
    await server.start(where);
    try {
      // Missing required version -> 400
      try {
        await client.request(where.socket, "POST", "/v1/upgrade", {} as any);
        throw new Error("expected 400");
      } catch (error) {
        expect(error).toBeInstanceOf(ControlError);
        expect((error as ControlError).data.status).toBe(400);
      }

      // Invalid deploy payload (neither image nor artifact) -> 400
      try {
        await client.request(where.socket, "POST", "/v1/apps/deploy", {
          env: "production",
        } as any);
        throw new Error("expected 400");
      } catch (error) {
        expect(error).toBeInstanceOf(ControlError);
        expect((error as ControlError).data.status).toBe(400);
      }

      // Polymorphic deploy: image vs archive both accepted
      expect(
        appDeployRequestSchema.safeParse({
          image: "ghcr.io/acme/web@sha256:abc",
          name: "web",
          env: "production",
          port: 3000,
        }).success,
      ).toBe(true);
      expect(
        appDeployRequestSchema.safeParse({
          artifact: "/tmp/app.tar.zst",
          env: "production",
        }).success,
      ).toBe(true);

      // Polymorphic restore: dismiss, dryRun, and full restore all accepted
      expect(
        appRestoreRequestSchema.safeParse({ key: "web/prod", dismiss: true })
          .success,
      ).toBe(true);
      expect(
        appRestoreRequestSchema.safeParse({
          key: "web/prod",
          dryRun: true,
          at: "2026-12-17T00:00:00Z",
        }).success,
      ).toBe(true);

      const dismissReply = await client.request(
        where.socket,
        "POST",
        "/v1/apps/restore",
        { key: "web/prod", dismiss: true },
      );
      expect(dismissReply).toEqual({ dismissed: true });

      // targetHealthSchema preserves TargetHealth wire fields (#Q5450)
      const health = {
        status: "degraded" as const,
        label: "s3://bucket/prefix",
        since: "2026-12-17T00:00:00Z",
        lastProbeAt: "2026-12-17T00:05:00Z",
        lastError: "ECONNREFUSED",
        failures: 2,
      };
      expect(targetHealthSchema.parse(health)).toEqual(health);

      // stackLogsRequestSchema leaves clamping/defaulting to Stacks.logs
      expect(
        stackLogsRequestSchema.safeParse({ key: "app/prod", lines: 0 }).success,
      ).toBe(true);
      expect(
        stackLogsRequestSchema.safeParse({ key: "app/prod", lines: 5000 })
          .success,
      ).toBe(true);
    } finally {
      await server.stop();
      await rm(where.dataDir, { recursive: true, force: true });
    }
  });
});
