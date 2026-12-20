import { describe, expect, it } from "bun:test";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Alepha } from "alepha";

import { ControlClient, ControlError } from "../src/control/ControlClient.ts";
import { ControlRefusal, ControlServer } from "../src/control/ControlServer.ts";
import type { BayPathSet } from "../src/core/BayPaths.ts";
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
