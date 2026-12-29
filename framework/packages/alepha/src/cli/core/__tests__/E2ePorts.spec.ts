import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Alepha } from "alepha";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { E2ePorts } from "../services/E2ePorts.ts";

describe("E2ePorts", () => {
  let dir: string;

  class SpecPorts extends E2ePorts {
    protected override directory(): string {
      return dir;
    }
  }

  const create = () => Alepha.create().inject(SpecPorts);

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "alepha-e2e-ports-spec-"));
    vi.stubEnv("E2E_PORT", undefined);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    rmSync(dir, { recursive: true, force: true });
  });

  it("answers the same ports for the same app, in the e2e band", async () => {
    const first = create();
    const taken = await first.take("/apps/one", 2);
    first.release();

    expect(new Set(taken).size).toBe(2);
    for (const port of taken) {
      expect(port).toBeGreaterThanOrEqual(E2ePorts.START);
      expect(port).toBeLessThanOrEqual(E2ePorts.END);
    }
    expect(await create().take("/apps/one", 2)).toEqual(taken);
  });

  it("never gives two runs the same port, before either has bound it", async () => {
    const runs = await Promise.all(
      Array.from({ length: 5 }, () => create().take("/apps/one", 2)),
    );

    expect(new Set(runs.flat()).size).toBe(10);
  });

  it("skips a port something listens on", async () => {
    const ports = create();
    const [port] = await ports.take("/apps/one", 1);
    ports.release();
    const server = createServer();
    await new Promise<void>((resolve) =>
      server.listen(port, "127.0.0.1", resolve),
    );

    try {
      expect(await create().take("/apps/one", 1)).not.toEqual([port]);
      expect(existsSync(join(dir, String(port)))).toBe(false);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });

  it("takes back the port of a run that was killed", async () => {
    const ports = create();
    const [port] = await ports.take("/apps/one", 1);
    ports.release();
    mkdirSync(dir, { recursive: true });
    // No process has this id: it is over every system's maximum.
    writeFileSync(join(dir, String(port)), "2147483646");

    expect(await create().take("/apps/one", 1)).toEqual([port]);
  });

  it("starts at E2E_PORT when it is set", async () => {
    vi.stubEnv("E2E_PORT", "4990");

    const [port] = await create().take("/apps/one", 1);
    expect(port).toBeGreaterThanOrEqual(4990);
    expect(port).toBeLessThan(5090);
  });
});
