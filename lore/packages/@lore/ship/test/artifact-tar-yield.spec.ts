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
   * The most entries walked in a row before the loop ran a 1 ms interval.
   * Entries and not milliseconds: on a busy machine the process itself waits
   * for a core, and that is not the walk holding the loop.
   */
  const longestRun = async (
    walk: (entry: () => void) => Promise<unknown>,
  ): Promise<number> => {
    let entries = 0;
    let longest = 0;
    const timer = setInterval(() => {
      entries = 0;
    }, 1);
    try {
      await walk(() => {
        busy(15);
        entries++;
        longest = Math.max(longest, entries);
      });
    } finally {
      clearInterval(timer);
    }
    return longest;
  };

  it("on a cached-manifest walk, whose skipped entries nobody is offered", async ({
    expect,
  }) => {
    const { fs, reader, source } = await setup();
    const run = await longestRun((entry) =>
      reader.extract(source, fs, "/deploy", {
        skip: (path) => {
          entry();
          return path.startsWith("/deploy/public/");
        },
      }),
    );
    // 120 ms of work, under the 200 ms rule.
    expect(run).toBeLessThan(8);
  });

  it("on an upload pass, whose callback takes every entry", async ({
    expect,
  }) => {
    const { fs, reader, source } = await setup();
    let offered = 0;
    const run = await longestRun((entry) =>
      reader.extract(source, fs, "/deploy", {
        skip: () => true,
        onSkipped: async () => {
          entry();
          offered++;
        },
      }),
    );
    expect(offered).toBe(41);
    expect(run).toBeLessThan(8);
  });
});
