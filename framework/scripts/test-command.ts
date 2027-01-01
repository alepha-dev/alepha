import { availableParallelism } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { $inject, z } from "alepha";
import { BunTestRunner, SharedTools, type TestOptions } from "alepha/cli";
import { $command, CommandError } from "alepha/command";

/**
 * The environment of the framework's specs: the services of `compose.yml`.
 * Lore's and docs' specs reach none.
 */
export const serviceEnv: Record<string, string> = {
  // No DATABASE_URL: a spec runs on in-memory SQLite unless it names its
  // database. A spec that runs on Postgres registers `AlephaOrmTestPostgres`,
  // which reads this one (#Q3470), the way REDIS_URL left this list in #E79.
  POSTGRES_TEST_URL: "postgres://postgres:postgres@127.0.0.1:15432/postgres",
  S3_ENDPOINT: "http://127.0.0.1:19090",
  // Not us-east-1: s3mini's createBucket always sends a LocationConstraint,
  // and a real S3 server refuses one naming the default region. It must match
  // the server's region, which the s3 service of compose.yml sets as well.
  S3_REGION: "eu-west-1",
  S3_ACCESS_KEY_ID: "mock",
  S3_SECRET_ACCESS_KEY: "mock",
  S3_BUCKET_NAME: "alepha-test",
};

/**
 * `test` of each product's `alepha.config.ts`: what its specs run with.
 */
export const repoTest = (env: Record<string, string>): TestOptions => ({
  // ⚠️ No LOG_LEVEL. Left unset, Alepha's logger keeps a test's logs in memory
  // and prints them when it fails; any value prints every warning of a green
  // run.
  env: { TZ: "Europe/Paris", ...env },
  // What `bun test` does not run: see `RepoTestCommand`.
  exclude: [
    "**/dist/**",
    "**/e2e/**",
    "**/*.e2e.spec.{ts,tsx}",
    "**/*.node.spec.{ts,tsx}",
    "**/*.broker.spec.{ts,tsx}",
  ],
  setupFiles: [fileURLToPath(new URL("./test-setup.ts", import.meta.url))],
  // For the specs that build a whole database schema inside the test, on a
  // runner. `TEST_TIMEOUT` is for a run that needs longer (#Q4750).
  testTimeout: Number(process.env.TEST_TIMEOUT) || 30_000,
  // A worker takes up to 1.5 GB on Lore's suite, and a laptop runs more than
  // one checkout.
  maxWorkers: Math.min(10, availableParallelism()),
});

/**
 * The Bun the CLI pins. This repository keeps `toolchain: "node"` for its other
 * tools, so nothing of the `bun` one is linked into its `node_modules`.
 */
export class RepoBunTools extends SharedTools {
  public override async bun(root = process.cwd()): Promise<string> {
    const { exitCode, stdout } = await this.shell
      .capture(["bun", "--version"])
      .catch(() => ({ exitCode: 1, stdout: "" }));
    if (exitCode === 0 && stdout.trim() === this.versions("bun").bun) {
      // The machine has that very version, as a CI runner does: no download.
      return "bun";
    }
    const folder = await this.install(root, "bun");
    const executable = this.bunExecutable({
      dir: join(folder, "node_modules", "bun"),
      from: join(folder, "package.json"),
    });
    await this.startBun(executable);
    return executable;
  }
}

/**
 * The CLI's runner, without what it says to an app that has other test
 * options or another runtime: both are on purpose here.
 */
export class RepoBunTestRunner extends BunTestRunner {
  protected override readonly tools = $inject(RepoBunTools);

  /**
   * What the published coverage is not about: demos, tooling, and the two
   * packages judged by their browser tests and by `yarn e2e-cli`.
   */
  protected static readonly NOT_COVERED = [
    "apps/examples/**",
    "apps/ui/**",
    "scripts/**",
    "packages/@alepha/ui/**",
    "packages/create-alepha/**",
  ];

  protected override async warnUnread(): Promise<void> {}
  protected override noteRuntime(): void {}

  protected override bunfig(
    ...args: Parameters<BunTestRunner["bunfig"]>
  ): string {
    const ignored = JSON.stringify(RepoBunTestRunner.NOT_COVERED);
    return `${super.bunfig(...args)}coveragePathIgnorePatterns = ${ignored}\n`;
  }

  public async specs(
    root: string,
    filters: string[],
    include?: string,
  ): Promise<string[]> {
    const passes = include
      ? [{ name: "node", options: { include: [include] } }]
      : this.passes();
    const files = await Promise.all(
      passes.map((it) => this.find(root, it, [])),
    );
    return this.filter(files.flat(), root, filters);
  }
}

/**
 * `yarn test` of the framework, Lore and docs (#E278).
 *
 * `bun test` runs the specs, `*.browser.spec` in jsdom. Vitest runs the
 * `*.node.spec` ones, whose subject is Node.js. The file's name decides, so a
 * spec never has two runners.
 *
 * It takes the slot of the CLI's `test`, which runs one or the other for a
 * whole app.
 */
export class RepoTestCommand {
  protected static readonly NODE_SPECS = "**/*.node.spec.{ts,tsx}";

  protected readonly runner = $inject(RepoBunTestRunner);

  public readonly test = $command({
    name: "test",
    description:
      "Run the specs on Bun, and the *.node.spec ones on Vitest. Pass a filter to run only matching files, e.g. `yarn test packages/alepha/src/orm`",
    args: z
      .array(z.string())
      .meta({
        title: "filter",
        description:
          "Only run spec files whose path matches one of these strings",
      })
      .optional(),
    flags: z.object({
      coverage: z
        .boolean()
        .describe(
          "Measure the coverage of the specs that run on Bun: lines and functions",
        )
        .optional(),
      shard: z
        .string()
        .regex(
          /^[1-9]\d*\/[1-9]\d*$/,
          "--shard takes <index>/<count>, e.g. 2/6",
        )
        .describe("Run one slice of the spec files, `<index>/<count>`")
        .optional(),
      dialect: z
        .enum(["sqlite", "postgres"])
        .describe(
          "Run the specs on this database. `postgres` needs POSTGRES_TEST_URL",
        )
        .optional(),
    }),
    env: z.object({
      BUN_TEST_ARGS: z
        .string()
        .describe("Additional arguments to pass to `bun test`. E.g., --bail")
        .default("")
        .optional(),
    }),
    handler: async ({ run, root, flags, env, args = [] }) => {
      if (flags.dialect) {
        if (flags.dialect === "postgres" && !process.env.POSTGRES_TEST_URL) {
          throw new CommandError("--dialect postgres needs POSTGRES_TEST_URL.");
        }
        // Read by the ORM in each spec's container (#Q3473).
        process.env.DATABASE_TEST_DIALECT = flags.dialect;
      }

      const onBun = await this.runner.specs(root, args);
      // A few seconds in all: one shard takes them.
      const onNode = /^(1\/|$)/.test(flags.shard ?? "")
        ? await this.runner.specs(root, args, RepoTestCommand.NODE_SPECS)
        : [];
      if (onBun.length === 0 && onNode.length === 0) {
        throw new CommandError(`No spec file matches ${args.join(", ")}.`);
      }

      // Both run, and one failure fails the command.
      let failure: unknown;
      const attempt = (step: Promise<unknown>) =>
        step.catch((error) => {
          failure ??= error;
        });

      if (onBun.length > 0) {
        const file = process.env.ALEPHA_PROGRESS_FILE;
        await attempt(
          this.runner.run({
            root,
            run,
            filters: args,
            shard: flags.shard,
            coverage: flags.coverage,
            args: env.BUN_TEST_ARGS,
            progress: file
              ? { file, parent: process.env.ALEPHA_PROGRESS_PARENT }
              : undefined,
          }),
        );
      }
      if (onNode.length > 0) {
        await attempt(
          run(
            `yarn vitest run ${onNode.map((it) => JSON.stringify(it)).join(" ")}`,
            { root, alias: "vitest (node)" },
          ),
        );
      }
      if (failure) {
        throw failure;
      }
    },
  });
}
