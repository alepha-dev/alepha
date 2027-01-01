import { Alepha } from "alepha";
import { CliProvider } from "alepha/command";
import { LinkProvider } from "alepha/server/links";
import {
  FileSystemProvider,
  MemoryFileSystemProvider,
  MemoryShellProvider,
  ShellProvider,
} from "alepha/system";
import { describe, expect, it } from "vitest";

import { QualityCommand } from "../commands/QualityCommand.ts";

/**
 * The command that closes the loop: read what `alepha test --coverage` wrote,
 * extract the totals, and post them - the totals ALONE, ~200 bytes. The two
 * reports they came from are read in full and thrown away; sending them made
 * the request 31x the server's body limit, so no push ever landed.
 *
 * Two of the fields it sends are NOT in the payload it reads, and both were
 * verified against a real vitest 4.1.10 run rather than assumed:
 *
 * - the report has **no top-level duration**, so it is derived;
 * - "skipped" has **two sources**, `numPendingTests` and `numTodoTests`, and
 *   there is one column.
 */
class FakeLinkProvider extends LinkProvider {
  public pushes: any[] = [];
  public rejectWith?: Error;

  /**
   * The two endpoints the command reaches: the slug lookup that turns
   * `--project alepha` into the integer id every project-scoped endpoint
   * takes, and the push itself.
   */
  public slugLookups: string[] = [];

  // matches the real client's own loose virtual-action shape
  override client(): any {
    return {
      getProjectBySlug: async (config: any) => {
        this.slugLookups.push(config.params.slug);
        return { id: 7, slug: config.params.slug };
      },
      pushQualityRun: async (config: any) => {
        if (this.rejectWith) throw this.rejectWith;
        this.pushes.push(config);
        return { id: "00000000-0000-4000-8000-000000000001" };
      },
    };
  }
}

/**
 * What vitest actually writes, trimmed to the fields the command reads.
 */
const coverageSummary = {
  total: {
    lines: { total: 100, covered: 71, skipped: 0, pct: 71.2 },
    statements: { total: 100, covered: 70, skipped: 0, pct: 70.9 },
    functions: { total: 100, covered: 64, skipped: 0, pct: 64.4 },
    branches: { total: 100, covered: 82, skipped: 0, pct: 82.1 },
  },
};

const testResults = {
  numTotalTests: 8526,
  numPassedTests: 8520,
  numFailedTests: 1,
  numPendingTests: 3,
  numTodoTests: 2,
  startTime: 1_788_195_327_291,
  testResults: [
    { startTime: 1_788_195_327_520, endTime: 1_788_195_328_268 },
    { startTime: 1_788_195_327_600, endTime: 1_788_195_459_291 },
  ],
};

describe("lore quality push", () => {
  const setup = async (
    options: {
      files?: Record<string, string>;
      env?: Record<string, string>;
      git?: Record<string, string>;
    } = {},
  ) => {
    const alepha = Alepha.create({
      env: {
        LORE_API_KEY: "lore_secret",
        LORE_PROJECT: "alepha",
        // ⚠️ Blanked unless a case sets them, and this is load-bearing rather
        // than tidy: these two are REAL variables in the environment this
        // suite runs in. GitHub Actions sets `GITHUB_SHA` and
        // `GITHUB_REF_NAME` on every job, so without this the git-fallback
        // cases below read the actual CI commit, never enter the fallback,
        // and assert nothing - passing on a laptop and failing in CI, which
        // is exactly what they did.
        GITHUB_SHA: "",
        GITHUB_REF_NAME: "",
        ...options.env,
      },
    })
      .with({ provide: FileSystemProvider, use: MemoryFileSystemProvider })
      .with({ provide: ShellProvider, use: MemoryShellProvider })
      .with({ provide: LinkProvider, use: FakeLinkProvider });

    const fs = alepha.inject(MemoryFileSystemProvider);
    const files = options.files ?? {
      "/repo/coverage/coverage-summary.json": JSON.stringify(coverageSummary),
      "/repo/coverage/test-results.json": JSON.stringify(testResults),
    };
    for (const [path, content] of Object.entries(files)) {
      await fs.writeFile(path, content);
    }

    const shell = alepha.inject(MemoryShellProvider);
    for (const [command, output] of Object.entries(options.git ?? {})) {
      shell.outputs.set(command, output);
    }

    return {
      cli: alepha.inject(CliProvider),
      command: alepha.inject(QualityCommand),
      link: alepha.inject(FakeLinkProvider),
      shell,
    };
  };

  const push = async (options: Parameters<typeof setup>[0] = {}, argv = "") => {
    const ctx = await setup(options);
    await ctx.cli.run(ctx.command.push, { argv, root: "/repo" });
    return ctx;
  };

  describe("what it sends", () => {
    it("posts the coverage totals under the named project", async () => {
      const ctx = await push({
        env: { GITHUB_SHA: "0b35cb3", GITHUB_REF_NAME: "main" },
      });

      expect(ctx.link.pushes).toHaveLength(1);
      const body = ctx.link.pushes[0].body;
      expect(body.coverage).toEqual({
        lines: 71.2,
        statements: 70.9,
        functions: 64.4,
        branches: 82.1,
      });
      expect(body.tests.total).toBe(8526);
      expect(body.tests.passed).toBe(8520);
      expect(body.tests.failed).toBe(1);
    });

    /**
     * Bun measures lines and functions only (#Q6715). A 0 here would draw the
     * project's branch coverage falling to nothing.
     */
    it("sends a measure the report does not have as absent, never as 0", async () => {
      const { lines, functions } = coverageSummary.total;
      const ctx = await push({
        env: { GITHUB_SHA: "0b35cb3", GITHUB_REF_NAME: "main" },
        files: {
          "/repo/coverage/coverage-summary.json": JSON.stringify({
            total: { lines, functions },
          }),
          "/repo/coverage/test-results.json": JSON.stringify(testResults),
        },
      });

      expect(JSON.parse(JSON.stringify(ctx.link.pushes[0].body))).toMatchObject(
        { coverage: { lines: 71.2, functions: 64.4 } },
      );
      const sent = JSON.parse(JSON.stringify(ctx.link.pushes[0].body.coverage));
      expect(Object.keys(sent).sort()).toEqual(["functions", "lines"]);
    });

    /**
     * ⚠️ Two sources, one column. Reading it back as `numPendingTests` alone
     * would under-report by every `.todo` in the suite.
     */
    it("sums pending and todo into one skipped count", async () => {
      const ctx = await push({
        env: { GITHUB_SHA: "0b35cb3", GITHUB_REF_NAME: "main" },
      });

      expect(ctx.link.pushes[0].body.tests.skipped).toBe(5);
    });

    /**
     * ⚠️ There is no top-level duration field in the vitest JSON report.
     * `'duration' in report` is false. It is the furthest per-file `endTime`
     * minus the run's own `startTime`, which is what makes a parallel run
     * report its wall clock rather than the sum of its files.
     */
    it("derives the duration from the furthest file end", async () => {
      const ctx = await push({
        env: { GITHUB_SHA: "0b35cb3", GITHUB_REF_NAME: "main" },
      });

      expect(ctx.link.pushes[0].body.durationMs).toBe(132_000);
    });

    /**
     * Nightly merges its shards' reports (#Q6803), and the merged report's
     * `startTime` is the merge's own, after every file. The last file is one
     * whose tests are all skipped: Vitest gives it the merge's time too.
     */
    it("measures a report merged from shards from its earliest file", async () => {
      const ctx = await push({
        env: { GITHUB_SHA: "0b35cb3", GITHUB_REF_NAME: "main" },
        files: {
          "/repo/coverage/coverage-summary.json":
            JSON.stringify(coverageSummary),
          "/repo/coverage/test-results.json": JSON.stringify({
            ...testResults,
            startTime: 1_788_195_900_000,
            testResults: [
              ...testResults.testResults,
              { startTime: 1_788_195_900_000, endTime: 1_788_195_900_000 },
            ],
          }),
        },
      });

      expect(ctx.link.pushes[0].body.durationMs).toBe(131_771);
    });

    /**
     * The reports are input, never payload. A regression here is not a
     * slightly bigger request: it is a 413 on every push, which is exactly
     * how this shipped the first time.
     */
    it("sends the totals alone, never the reports they came from", async () => {
      const ctx = await push({
        env: { GITHUB_SHA: "0b35cb3", GITHUB_REF_NAME: "main" },
      });

      const body = ctx.link.pushes[0].body;
      expect(body.reports).toBeUndefined();
      expect(Object.keys(body).sort()).toEqual([
        "branch",
        "commitSha",
        "coverage",
        "durationMs",
        "tests",
      ]);
      // A day is not the caller's to name: the server stamps it.
      expect(body.day).toBeUndefined();
    });
  });

  describe("which commit", () => {
    /**
     * ⚠️ `GITHUB_SHA` is the commit the run started on. The Release job
     * commits `release: X` before it pushes, and 0.31.1's artifacts were
     * recorded against the commit before it.
     */
    it("names the checked-out commit, not the one the run started on", async () => {
      const ctx = await push({
        env: { GITHUB_SHA: "cafebabe1234", GITHUB_REF_NAME: "release/1.0" },
        git: { "git rev-parse HEAD": "e278fe15abcd\n" },
      });

      expect(ctx.link.pushes[0].body.commitSha).toBe("e278fe15abcd");
      expect(ctx.link.pushes[0].body.branch).toBe("release/1.0");
    });

    it("takes the branch from CI without asking git", async () => {
      const ctx = await push({
        env: { GITHUB_SHA: "cafebabe1234", GITHUB_REF_NAME: "release/1.0" },
        git: { "git rev-parse --abbrev-ref HEAD": "HEAD\n" },
      });

      expect(ctx.link.pushes[0].body.branch).toBe("release/1.0");
      expect(ctx.shell.wasCalled("git rev-parse --abbrev-ref HEAD")).toBe(
        false,
      );
    });

    it("files the run under --branch when one is given", async () => {
      const ctx = await push(
        { env: { GITHUB_SHA: "cafebabe1234", GITHUB_REF_NAME: "main" } },
        "--branch lore/main",
      );

      expect(ctx.link.pushes[0].body.branch).toBe("lore/main");
      expect(ctx.link.pushes[0].body.commitSha).toBe("cafebabe1234");
    });

    it("falls back to GITHUB_SHA where git names no commit", async () => {
      const ctx = await setup({
        env: { GITHUB_SHA: "cafebabe1234", GITHUB_REF_NAME: "main" },
      });
      ctx.shell.errors.set("git rev-parse HEAD", "not a git repository");
      await ctx.cli.run(ctx.command.push, { argv: "", root: "/repo" });

      expect(ctx.link.pushes[0].body.commitSha).toBe("cafebabe1234");
    });

    /**
     * ⚠️ Not `git rev-parse --abbrev-ref HEAD`: a CI checkout is detached by
     * default, where that answers the literal string `HEAD`.
     */
    it("falls back to git, through ShellProvider", async () => {
      const ctx = await push({
        git: {
          "git rev-parse HEAD": "abc1234def5678\n",
          "git rev-parse --abbrev-ref HEAD": "feature/quality\n",
        },
      });

      expect(ctx.link.pushes[0].body.commitSha).toBe("abc1234def5678");
      expect(ctx.link.pushes[0].body.branch).toBe("feature/quality");
    });

    it("does not send a detached HEAD as a branch name", async () => {
      const ctx = await push({
        git: {
          "git rev-parse HEAD": "abc1234def5678\n",
          "git rev-parse --abbrev-ref HEAD": "HEAD\n",
        },
      });

      expect(ctx.link.pushes[0].body.branch).not.toBe("HEAD");
    });
  });

  describe("--project", () => {
    it("overrides the configured project for one invocation", async () => {
      const ctx = await push(
        { env: { GITHUB_SHA: "0b35cb3", GITHUB_REF_NAME: "main" } },
        "--project other",
      );

      expect(ctx.link.slugLookups).toEqual(["other"]);
    });

    /**
     * `--project` names a project the way a person does, by the slug in its
     * URL. Every project-scoped endpoint takes an integer id, so the command
     * translates rather than making Lore grow a second gate shape.
     */
    it("resolves the slug to the integer id the endpoint takes", async () => {
      const ctx = await push({
        env: { GITHUB_SHA: "0b35cb3", GITHUB_REF_NAME: "main" },
      });

      expect(ctx.link.slugLookups).toEqual(["alepha"]);
      expect(ctx.link.pushes[0].params.projectId).toBe(7);
    });

    /**
     * A caller that already holds an id pays no round trip for it.
     */
    it("takes a numeric project as an id, with no lookup", async () => {
      const ctx = await push(
        { env: { GITHUB_SHA: "0b35cb3", GITHUB_REF_NAME: "main" } },
        "--project 42",
      );

      expect(ctx.link.slugLookups).toEqual([]);
      expect(ctx.link.pushes[0].params.projectId).toBe(42);
    });
  });

  describe("when it cannot", () => {
    /**
     * The single most-hit surface of this whole epic: someone runs the push
     * without the run that produces its input.
     */
    it("names the command that writes the reports", async () => {
      const ctx = await setup({ files: {} });

      await expect(
        ctx.cli.run(ctx.command.push, { argv: "", root: "/repo" }),
      ).rejects.toThrow(/alepha test --coverage/);
    });

    it("names the file it could not find", async () => {
      const ctx = await setup({
        files: {
          "/repo/coverage/coverage-summary.json":
            JSON.stringify(coverageSummary),
        },
      });

      await expect(
        ctx.cli.run(ctx.command.push, { argv: "", root: "/repo" }),
      ).rejects.toThrow(/test-results\.json/);
    });

    /**
     * Fail loudly, with no opt-out flag in v1. The safety comes from where the
     * command runs - a main-only coverage job that gates nothing - rather than
     * from a flag that would let a broken push go unnoticed.
     */
    it("lets a failed push fail the build", async () => {
      const ctx = await setup({
        env: { GITHUB_SHA: "0b35cb3", GITHUB_REF_NAME: "main" },
      });
      ctx.link.rejectWith = new Error("401 Unauthorized");

      await expect(
        ctx.cli.run(ctx.command.push, { argv: "", root: "/repo" }),
      ).rejects.toThrow();
    });
  });
});
