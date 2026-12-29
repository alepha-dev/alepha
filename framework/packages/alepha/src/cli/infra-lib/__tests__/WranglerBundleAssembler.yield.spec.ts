import { Alepha } from "alepha";
import { FileSystemProvider, MemoryFileSystemProvider } from "alepha/system";
import { describe, it } from "vitest";

import { WranglerBundleAssembler } from "../services/WranglerBundleAssembler.ts";

const busy = (ms: number) => {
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

  it("while it reads them", async ({ expect }) => {
    const assembler = await setup();
    let read = 0;
    const stall = await longestStall(async () => {
      read = (await assembler.modules("/deploy", {})).length;
    });
    expect(read).toBe(60);
    // Headroom under the 200 ms rule: a shared runner is slow, not 5x slow.
    expect(stall).toBeLessThan(120);
  });

  it("while it looks for their source maps", async ({ expect }) => {
    const assembler = await setup();
    const modules = await assembler.modules("/deploy", {});
    const stall = await longestStall(() =>
      assembler.sourceMaps("/deploy", modules, {}),
    );
    expect(stall).toBeLessThan(120);
  });
});
