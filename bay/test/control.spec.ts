import { describe, expect, it } from "bun:test";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Alepha } from "alepha";

import { ControlClient, ControlError } from "../src/control/ControlClient.ts";
import { ControlRefusal, ControlServer } from "../src/control/ControlServer.ts";
import type { BayPathSet } from "../src/core/BayPaths.ts";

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
      expect(refused).rejects.toBeInstanceOf(ControlError);
      expect(refused).rejects.toThrow("busy, try later");
      expect(client.request(where.socket, "GET", "/nope")).rejects.toThrow(
        "no route",
      );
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
      expect(second.start(where)).rejects.toThrow(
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
