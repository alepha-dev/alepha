import { fileURLToPath } from "node:url";

import { $inject, z } from "alepha";
import { $command, CommandError } from "alepha/command";
import { FileSystemProvider } from "alepha/system";

/**
 * `alepha test` on `bun test` (prototype of folio F1625). Server specs run in a
 * plain Bun process; `*.browser.spec.*` run in a second one, with jsdom and the
 * `browser` export condition, which is per process in Bun.
 */
export class TestCommand {
  protected readonly fs = $inject(FileSystemProvider);

  public readonly test = $command({
    name: "test",
    description: "Run tests using bun test",
    args: z.text({ title: "filter" }).optional(),
    flags: z.object({
      coverage: z.boolean().optional(),
      shard: z.string().optional(),
      dialect: z.enum(["sqlite", "postgres"]).optional(),
    }),
    handler: async ({ run, root, flags, args }) => {
      if (flags.dialect === "postgres" && !process.env.POSTGRES_TEST_URL) {
        throw new CommandError("--dialect postgres needs POSTGRES_TEST_URL");
      }
      if (flags.dialect) process.env.DATABASE_TEST_DIALECT = flags.dialect;
      const files = await Array.fromAsync(
        new Bun.Glob("**/*.spec.{ts,tsx}").scan({ cwd: root }),
      );
      const specs = files.filter(
        (it) =>
          !/(^|\/)(node_modules|dist|e2e)\//.test(it) &&
          !/\.(bun|broker)\.spec\./.test(it) &&
          (!args || it.includes(args)),
      );
      const setup = fileURLToPath(
        new URL("../../../testing/vitest/setup.ts", import.meta.url),
      );
      const dom = specs.filter((it) => it.includes(".browser.spec."));
      const node = specs.filter((it) => !dom.includes(it));
      const more = [
        flags.shard && `--shard=${flags.shard}`,
        flags.coverage && "--coverage --coverage-reporter=lcov",
      ];
      await this.fs.mkdir(this.fs.join(root, "node_modules/.alepha"), {
        recursive: true,
      });
      const go = async (name: string, list: string[], extra = "") => {
        if (list.length === 0) return;
        const file = `node_modules/.alepha/specs-${name}.txt`;
        await this.fs.writeFile(this.fs.join(root, file), list.join("\n"));
        await run(
          [
            "bun test --parallel --timeout 10000",
            extra,
            ...more,
            `--files-from ${file}`,
          ]
            .filter(Boolean)
            .join(" "),
          { root },
        );
      };
      await go("node", node);
      await go(
        "dom",
        dom,
        `--conditions browser --environment jsdom --preload ${setup}`,
      );
    },
  });
}
