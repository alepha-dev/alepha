import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { $inject, Alepha, z } from "alepha";
import {
  LogDestinationProvider,
  MemoryDestinationProvider,
} from "alepha/logger";
import { FileSystemProvider, NodeFileSystemProvider } from "alepha/system";

import { $action, AlephaServer, ServerProvider } from "../index.ts";
import { BunHttpServerProvider } from "../providers/BunHttpServerProvider.ts";

/**
 * A file read from disk keeps its `content-length` on Bun, which drops the
 * header of any stream written in JavaScript (#Q6733).
 */
describe("file replies and content-length (bun)", () => {
  const content = Array.from({ length: 200_000 }, (_, i) =>
    String.fromCharCode(97 + (i % 26)),
  ).join("");
  const large = 40_000_000;
  let dir = "";
  let alepha: Alepha;
  let hostname = "";

  class ShortIdleBunServer extends BunHttpServerProvider {
    protected override readonly idleTimeout = 1;
  }

  class App {
    fs = $inject(FileSystemProvider);
    album = $action({
      method: "GET",
      path: "/album",
      schema: { response: z.file() },
      handler: () => this.fs.createFile({ path: join(dir, "album.txt") }),
    });
    large = $action({
      method: "GET",
      path: "/large",
      schema: { response: z.file() },
      handler: () => this.fs.createFile({ path: join(dir, "large.bin") }),
    });
    gone = $action({
      method: "GET",
      path: "/gone",
      schema: { response: z.file() },
      handler: () => this.fs.createFile({ path: join(dir, "gone.txt") }),
    });
    empty = $action({
      method: "GET",
      path: "/empty",
      schema: { response: z.file() },
      handler: () => this.fs.createFile({ path: join(dir, "empty.txt") }),
    });
  }

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "alepha-bun-files-"));
    await writeFile(join(dir, "album.txt"), content);
    await writeFile(join(dir, "empty.txt"), "");
    await writeFile(join(dir, "large.bin"), Buffer.alloc(large));
    alepha = Alepha.create({ env: { NODE_ENV: "test" } })
      .with({ provide: FileSystemProvider, use: NodeFileSystemProvider })
      .with({ provide: ServerProvider, use: ShortIdleBunServer })
      .with({ provide: LogDestinationProvider, use: MemoryDestinationProvider })
      .with(App)
      .with(AlephaServer);
    await alepha.start();
    hostname = alepha.inject(ServerProvider).hostname;
  });

  afterAll(async () => {
    await alepha.stop();
    await rm(dir, { recursive: true, force: true });
  });

  const get = (headers: Record<string, string>) =>
    fetch(`${hostname}/api/album`, { headers });

  it("sends a whole file with its length", async () => {
    const res = await get({ "accept-encoding": "identity" });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-length")).toBe(String(content.length));
    expect(res.headers.get("transfer-encoding")).toBeNull();
    expect(await res.text()).toBe(content);
  });

  it("sends a range with its own length, never compressed", async () => {
    for (const [range, from, to] of [
      ["bytes=0-9", 0, 10],
      ["bytes=70000-149999", 70_000, 150_000],
      ["bytes=-7", content.length - 7, content.length],
    ] as const) {
      const res = await get({ range, "accept-encoding": "gzip" });
      expect(res.status).toBe(206);
      expect(res.headers.get("content-encoding")).toBeNull();
      expect(res.headers.get("content-length")).toBe(String(to - from));
      expect(await res.text()).toBe(content.slice(from, to));
    }
  });

  it("answers 500 for a file that is not there, and logs why", async () => {
    const memory = alepha.inject(MemoryDestinationProvider);
    memory.clear();
    const res = await fetch(`${hostname}/api/gone`);
    expect(res.status).toBe(500);
    expect(
      memory.wasLogged(
        /Response stream failed before its first chunk/,
        "ERROR",
      ),
    ).toBe(true);

    const empty = await fetch(`${hostname}/api/empty`);
    expect(empty.status).toBe(200);
    expect(await empty.text()).toBe("");
  });

  it("does not cut a download whose client pauses longer than the idle timeout", async () => {
    const url = new URL(hostname);
    const received = await new Promise<number>((resolve, reject) => {
      const client = connect(Number(url.port), url.hostname);
      let bytes = 0;
      client.once("data", () => {
        client.pause();
        // Bun counts its idle timeouts in steps of four seconds.
        setTimeout(() => client.resume(), 9_000);
      });
      client.on("data", (chunk) => {
        bytes += chunk.length;
        if (bytes >= large) client.destroy();
      });
      client.on("close", () => resolve(bytes));
      client.on("error", reject);
      client.write(
        `GET /api/large HTTP/1.1\r\nhost: ${url.host}\r\naccept-encoding: identity\r\n\r\n`,
      );
    });
    expect(received).toBeGreaterThanOrEqual(large);
  }, 20_000);
});
