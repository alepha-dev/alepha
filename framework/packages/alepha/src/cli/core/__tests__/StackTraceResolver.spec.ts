import { Alepha } from "alepha";
import { CliProvider } from "alepha/command";
import { FileSystemProvider, MemoryFileSystemProvider } from "alepha/system";
import { describe, it } from "vitest";

import { StackTraceCommand } from "../commands/stacktrace.ts";
import { StackTraceResolver } from "../services/StackTraceResolver.ts";

/**
 * A real map: line 1 of the chunk, column 11 (`throw`), comes from
 * `src/Db.ts:3:5`. `AAAA` starts at 0, `UAEI` moves 10 columns on, 2 lines
 * and 4 columns down in the source.
 */
const MAP = JSON.stringify({
  version: 3,
  sources: ["../../../src/Db.ts"],
  names: [],
  mappings: "AAAA,UAEI",
});

describe("StackTraceResolver", () => {
  const createEnv = async () => {
    const alepha = Alepha.create().with({
      provide: FileSystemProvider,
      use: MemoryFileSystemProvider,
    });
    const fs = alepha.inject(MemoryFileSystemProvider);
    await fs.writeFile("/maps/server/bun/Di-y_k.js.map", MAP);
    return { alepha, fs, resolver: alepha.inject(StackTraceResolver) };
  };

  it("names the source file and line, and keeps the function", async ({
    expect,
  }) => {
    const { resolver } = await createEnv();
    const { text, resolved } = await resolver.resolve(
      "Error: no\n    at connect (./server/bun/Di-y_k.js:1:11)\n    at main (native)",
      { maps: "/maps" },
    );
    expect(text).toBe(
      "Error: no\n    at connect (src/Db.ts:3:5)\n    at main (native)",
    );
    expect(resolved).toBe(1);
  });

  it("reads a JSON log line, and a path before server/", async ({ expect }) => {
    const { resolver } = await createEnv();
    const line = JSON.stringify({
      stack:
        "at a (/app/server/bun/Di-y_k.js:1:11)\n    at file:///app/server/bun/Di-y_k.js:1:1",
    });
    const { text } = await resolver.resolve(line, { maps: "/maps" });
    expect(JSON.parse(text).stack).toBe(
      "at a (src/Db.ts:3:5)\n    at src/Db.ts:1:1",
    );
  });

  it("leaves a chunk with no map as it was, and names it", async ({
    expect,
  }) => {
    const { resolver } = await createEnv();
    const { text, missing } = await resolver.resolve(
      "at a (./server/bun/Di-y_k.js:1:11) at b (./server/bun/other.js:4:2)",
      { maps: "/maps" },
    );
    expect(text).toBe("at a (src/Db.ts:3:5) at b (./server/bun/other.js:4:2)");
    expect(missing).toEqual(["server/bun/other.js"]);
  });

  it("says so when the maps are of another build", async ({ expect }) => {
    const { resolver } = await createEnv();
    await expect(
      resolver.resolve("at b (./server/bun/other.js:4:2)", { maps: "/maps" }),
    ).rejects.toThrow(/No source map in '\/maps'.*very build/s);
  });

  it("reads --file, and dist/sourcemaps by default", async ({ expect }) => {
    class TestStackTraceCommand extends StackTraceCommand {
      public output = "";
      protected override write(text: string): void {
        this.output += text;
      }
    }
    const { alepha, fs } = await createEnv();
    await fs.writeFile("/app/dist/sourcemaps/server/bun/Di-y_k.js.map", MAP);
    await fs.writeFile("/app/error.log", "at a (./server/bun/Di-y_k.js:1:11)");
    const command = alepha.inject(TestStackTraceCommand);
    await alepha.inject(CliProvider).run(command.stacktrace, {
      root: "/app",
      argv: "--file error.log",
    });
    expect(command.output).toBe("at a (src/Db.ts:3:5)");
  });
});
