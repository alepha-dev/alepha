import { Alepha } from "alepha";
import {
  CliProvider,
  ConsoleOutputProvider,
  MemoryOutputProvider,
} from "alepha/command";
import {
  FileSystemProvider,
  MemoryFileSystemProvider,
  MemoryShellProvider,
  ShellProvider,
} from "alepha/system";
import { describe, it } from "vitest";

import { CodeCommand } from "../commands/CodeCommand.ts";
import { LoreProjectResolver } from "../services/LoreProjectResolver.ts";

describe("CodeCommand log -n / --limit (#Q5681)", () => {
  const create = () => {
    const alepha = Alepha.create({
      env: {
        LOG_LEVEL: "error",
        LORE_API_KEY: "k",
        LORE_URL: "https://lore.test",
        LORE_PROJECT: "acme",
        HOME: "/nonexistent",
      },
    })
      .with({ provide: FileSystemProvider, use: MemoryFileSystemProvider })
      .with({ provide: ShellProvider, use: MemoryShellProvider })
      .with({ provide: ConsoleOutputProvider, use: MemoryOutputProvider });

    const printed = alepha.inject(MemoryOutputProvider).lines;
    const queries: Array<{
      ref?: string;
      path?: string;
      page?: number;
      limit?: number;
    }> = [];

    const resolver = alepha.inject(LoreProjectResolver);
    Object.assign(resolver as unknown as Record<string, unknown>, {
      named: async () => ({
        project: { id: 7, slug: "acme", title: "Acme" },
        projectId: 7,
      }),
    });

    const code = alepha.inject(CodeCommand);
    Object.assign(code as unknown as Record<string, unknown>, {
      browser: {
        getCodeLog: async (req: {
          params: { projectId: number };
          query: {
            ref?: string;
            path?: string;
            page?: number;
            limit?: number;
          };
        }) => {
          queries.push(req.query);
          const count = req.query.limit ?? 30;
          return {
            revision: { name: "main", sha: "a".repeat(40) },
            path: req.query.path ?? "",
            page: req.query.page ?? 0,
            more: true,
            indexing: false,
            commits: Array.from({ length: count }, (_, i) => ({
              sha: `${String(i + 1).padStart(9, "0")}${"a".repeat(31)}`,
              subject: `commit ${i + 1}`,
              authorName: "Ada",
              committedAt: 1_700_000_000 + i,
              quests: [],
            })),
          };
        },
      },
    });

    const run = (argv: string) =>
      alepha.inject(CliProvider).run(code.log, { argv });

    return { printed, queries, run };
  };

  it("accepts -n <limit> and passes limit to getCodeLog", async ({
    expect,
  }) => {
    const { printed, queries, run } = create();
    await run("-n 5");

    expect(queries).toEqual([
      { ref: undefined, path: undefined, page: undefined, limit: 5 },
    ]);
    expect(printed).toHaveLength(6);
    expect(printed[0]).toContain("commit 1");
    expect(printed[4]).toContain("commit 5");
    expect(printed[5]).toBe("... more: --page 1 --limit 5");
  });

  it("accepts --limit <n> alongside path and --ref", async ({ expect }) => {
    const { printed, queries, run } = create();
    await run("--limit 3 --ref main src/app.ts");

    expect(queries).toEqual([
      { ref: "main", path: "src/app.ts", page: undefined, limit: 3 },
    ]);
    expect(printed).toHaveLength(4);
    expect(printed[3]).toBe("... more: --page 1 --limit 3");
  });
});
