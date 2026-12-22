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

import { FolioCommand } from "../commands/FolioCommand.ts";

/**
 * `lore folio row`: the JSON a flag carries is as long as the cells or the
 * conditions it writes, inline or from a file.
 */
describe("lore folio row", () => {
  const create = () => {
    const alepha = Alepha.create({
      env: {
        LOG_LEVEL: "error",
        LORE_API_KEY: "k",
        LORE_URL: "https://lore.test",
        LORE_PROJECT: "hello",
        HOME: "/nonexistent",
      },
    })
      .with({ provide: FileSystemProvider, use: MemoryFileSystemProvider })
      .with({ provide: ShellProvider, use: MemoryShellProvider })
      .with({ provide: ConsoleOutputProvider, use: MemoryOutputProvider });
    const updated: any[] = [];
    const listed: any[] = [];
    const command = alepha.inject(FolioCommand);
    Object.assign(command as unknown as Record<string, unknown>, {
      projects: { named: async () => ({ projectId: 7 }) },
      folioApi: { getByShortId: async () => ({ id: "folio-id" }) },
      tableApi: {
        getFolioTable: async () => ({ columns: [] }),
        listFolioRows: async (request: unknown) => {
          listed.push(request);
          return { total: 0, rows: [] };
        },
        updateFolioRow: async (request: unknown) => {
          updated.push(request);
          return { number: 3, version: 2, replaced: [] };
        },
      },
    });
    const run = async (sub: "rowUpdate" | "rowList", argv: string) => {
      await alepha.inject(CliProvider).run(command[sub] as any, { argv });
    };
    return { fs: alepha.inject(FileSystemProvider), run, updated, listed };
  };

  it("update takes --cells over 255 characters, inline or from a file (#Q6123)", async ({
    expect,
  }) => {
    const cells = { Notes: "n".repeat(2000) };
    const { fs, run, updated } = create();
    await fs.writeFile("/cells.json", JSON.stringify(cells, null, 2));

    await run("rowUpdate", `F12 --row 3 --cells ${JSON.stringify(cells)}`);
    await run("rowUpdate", "F12 --row 3 --cells @/cells.json");

    expect(updated.map((request) => request.body.cells)).toEqual([
      cells,
      cells,
    ]);
  });

  it("list takes --where over 255 characters, inline or from a file (#Q6123)", async ({
    expect,
  }) => {
    const where = Array.from({ length: 12 }, (_, index) => ({
      column: `Column${index}`,
      contains: "value",
    }));
    const { fs, run, listed } = create();
    await fs.writeFile("/where.json", JSON.stringify(where, null, 2));

    await run("rowList", `F12 --output json --where ${JSON.stringify(where)}`);
    await run("rowList", "F12 --output json --where @/where.json");

    expect(listed.map((request) => request.query.where)).toEqual([
      where,
      where,
    ]);
  });
});
