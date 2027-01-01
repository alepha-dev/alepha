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
 *
 * Counted in entries, never in milliseconds: a wall clock also counts what
 * the machine gives to other processes, and the spec went red on a busy one
 * (#Q6852).
 */
describe("extracting an artifact yields to the event loop", () => {
  /**
   * At least `ms` of synchronous work, as a hash or a header parse is. A busy
   * machine only makes it longer, so the reader yields sooner.
   */
  const busy = (ms: number) => {
    const until = performance.now() + ms;
    while (performance.now() < until) {
      // Nothing else to do.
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
   * How many entries `run` worked in all, and the most it worked without the
   * loop taking a turn in between.
   *
   * A turn is a zero timer re-armed as it fires. Node runs the timers of one
   * duration in the order they were armed, and the reader's own yield is a
   * zero timer too: this one always fires before the reader goes on.
   */
  const countPerTurn = async (
    run: (work: () => void) => Promise<unknown>,
  ): Promise<{ total: number; longest: number }> => {
    let total = 0;
    let sinceTurn = 0;
    let longest = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const arm = () => {
      timer = setTimeout(() => {
        sinceTurn = 0;
        arm();
      }, 0);
    };
    arm();
    try {
      await run(() => {
        busy(15);
        total++;
        longest = Math.max(longest, ++sinceTurn);
      });
    } finally {
      clearTimeout(timer);
    }
    return { total, longest };
  };

  // The reader yields once 25 ms have gone: after two entries at most.
  const MOST_PER_TURN = 2;

  it("on a cached-manifest walk, whose skipped entries nobody is offered", async ({
    expect,
  }) => {
    const { fs, reader, source } = await setup();
    const { total, longest } = await countPerTurn((work) =>
      reader.extract(source, fs, "/deploy", {
        skip: (path) => {
          work();
          return path.startsWith("/deploy/public/");
        },
      }),
    );
    expect(total).toBe(41);
    expect(longest).toBeLessThanOrEqual(MOST_PER_TURN);
  });

  it("on an upload pass, whose callback takes every entry", async ({
    expect,
  }) => {
    const { fs, reader, source } = await setup();
    const { total, longest } = await countPerTurn((work) =>
      reader.extract(source, fs, "/deploy", {
        skip: () => true,
        onSkipped: async () => work(),
      }),
    );
    expect(total).toBe(41);
    expect(longest).toBeLessThanOrEqual(MOST_PER_TURN);
  });
});
