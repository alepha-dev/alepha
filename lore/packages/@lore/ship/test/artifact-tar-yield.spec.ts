import { Alepha } from "alepha";
import { FileSystemProvider, MemoryFileSystemProvider } from "alepha/system";
import { describe, it } from "vitest";

import { ArtifactTarReader } from "../src/api/index.ts";
import { gzip, tar } from "../src/testing/index.ts";

/**
 * The walk of an artifact gives the event loop a turn on its own (#Q5890):
 * a deploy's cached-manifest pass (no `onSkipped`) and its upload pass
 * (`readAll`) both held it past 200 ms on a large site, since neither
 * callback yields. Each entry here costs 15 ms of synchronous work, so the
 * entries of one decompressed chunk held the loop about 240 ms before the
 * reader yielded on its own.
 */
describe("extracting an artifact yields to the event loop", () => {
  const busy = (ms: number) => {
    const until = performance.now() + ms;
    while (performance.now() < until) {
      // Synchronous work, as a hash or a header parse is.
    }
  };

  const setup = async () => {
    const alepha = Alepha.create({ env: { LOG_LEVEL: "error" } }).with({
      provide: FileSystemProvider,
      use: MemoryFileSystemProvider,
    });
    const entries: Record<string, string> = { "manifest.json": "{}" };
    for (let i = 0; i < 40; i++) entries[`public/${i}.js`] = `a${i}`;
    return {
      fs: alepha.inject(MemoryFileSystemProvider),
      reader: alepha.inject(ArtifactTarReader),
      source: await gzip(tar(entries)),
    };
  };

  /**
   * The longest the loop went without running a 1 ms interval while `run`
   * worked.
   */
  const longestStall = async (run: () => Promise<unknown>) => {
    let last = performance.now();
    let longest = 0;
    const timer = setInterval(() => {
      const now = performance.now();
      longest = Math.max(longest, now - last);
      last = now;
    }, 1);
    try {
      await run();
    } finally {
      clearInterval(timer);
    }
    return Math.max(longest, performance.now() - last);
  };

  it("on a cached-manifest walk, whose skipped entries nobody is offered", async ({
    expect,
  }) => {
    const { fs, reader, source } = await setup();
    const stall = await longestStall(() =>
      reader.extract(source, fs, "/deploy", {
        skip: (path) => {
          busy(15);
          return path.startsWith("/deploy/public/");
        },
      }),
    );
    // Headroom under the 200 ms rule: a shared runner is slow, not 3x slow.
    expect(stall).toBeLessThan(120);
  });

  it("on an upload pass, whose callback takes every entry", async ({
    expect,
  }) => {
    const { fs, reader, source } = await setup();
    let offered = 0;
    const stall = await longestStall(() =>
      reader.extract(source, fs, "/deploy", {
        skip: () => true,
        onSkipped: async () => {
          busy(15);
          offered++;
        },
      }),
    );
    expect(offered).toBe(41);
    expect(stall).toBeLessThan(120);
  });
});
