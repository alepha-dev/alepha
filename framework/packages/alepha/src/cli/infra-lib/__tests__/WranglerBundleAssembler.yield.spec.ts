import { Alepha } from "alepha";
import { FileSystemProvider, MemoryFileSystemProvider } from "alepha/system";
import { describe, it } from "vitest";

import { WranglerBundleAssembler } from "../services/WranglerBundleAssembler.ts";

/**
 * Modules worked on since a timer last ran.
 */
let sinceTick = 0;

const busy = (ms: number) => {
  sinceTick++;
  const until = performance.now() + ms;
  while (performance.now() < until) {
    // Synchronous work, as a copy or a scan of a module is.
  }
};

/**
 * A build in memory whose reads each cost 5 ms.
 */
class SlowFileSystem extends MemoryFileSystemProvider {
  public override async readFile(path: string) {
    busy(5);
    return await super.readFile(path);
  }
}

class SlowAssembler extends WranglerBundleAssembler {
  protected override sourceMappingUrl(code: string) {
    busy(5);
    return super.sourceMappingUrl(code);
  }
}

/**
 * Lore's deploy assembles the upload from memory, where no `await` lets I/O
 * in: 60 modules at 5 ms each held the event loop 300 ms (#Q6490).
 */
describe("assembling a Worker's modules yields to the event loop", () => {
  const setup = async () => {
    const alepha = Alepha.create({ env: { LOG_LEVEL: "error" } })
      .with({ provide: FileSystemProvider, use: SlowFileSystem })
      .with({ provide: WranglerBundleAssembler, use: SlowAssembler });
    const fs = alepha.inject(SlowFileSystem);
    for (let i = 0; i < 60; i++) {
      await fs.writeFile(
        `/deploy/server/workerd/m${i}.js`,
        `export {}; //${i}`,
      );
    }
    return alepha.inject(WranglerBundleAssembler);
  };

  /**
   * The most modules `run` worked on between two runs of a 1 ms interval.
   *
   * A count, not a duration: a busy machine stretches the 5 ms a module
   * takes, so a stall in milliseconds says how loaded it is. It never raises
   * this one, since slower modules only reach the 25 ms of a yield sooner.
   */
  const longestRun = async (run: () => Promise<unknown>) => {
    let longest = 0;
    sinceTick = 0;
    const tick = () => {
      longest = Math.max(longest, sinceTick);
      sinceTick = 0;
    };
    const timer = setInterval(tick, 1);
    try {
      await run();
    } finally {
      clearInterval(timer);
    }
    tick();
    return longest;
  };

  it("while it reads them", async ({ expect }) => {
    const assembler = await setup();
    let read = 0;
    const longest = await longestRun(async () => {
      read = (await assembler.modules("/deploy", {})).length;
    });
    expect(read).toBe(60);
    // Five modules make the 25 ms, and all 60 run at once without a yield.
    expect(longest).toBeLessThan(12);
  });

  it("while it looks for their source maps", async ({ expect }) => {
    const assembler = await setup();
    const modules = await assembler.modules("/deploy", {});
    const longest = await longestRun(() =>
      assembler.sourceMaps("/deploy", modules, {}),
    );
    expect(longest).toBeLessThan(12);
  });
});
