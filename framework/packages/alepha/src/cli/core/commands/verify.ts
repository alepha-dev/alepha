import { $inject, Alepha } from "alepha";
import { $command, type RunnerMethod } from "alepha/command";
import { FileSystemProvider } from "alepha/system";

import { checkOptions } from "../atoms/checkOptions.ts";
import { type VerifyTask, verifyOptions } from "../atoms/verifyOptions.ts";
import { AlephaCliUtils } from "../services/AlephaCliUtils.ts";
import { E2eRunner } from "../services/E2eRunner.ts";
import { PackageManagerUtils } from "../services/PackageManagerUtils.ts";

export class VerifyCommand {
  protected readonly utils = $inject(AlephaCliUtils);
  protected readonly e2e = $inject(E2eRunner);
  protected readonly pm = $inject(PackageManagerUtils);
  protected readonly alepha = $inject(Alepha);
  protected readonly fs = $inject(FileSystemProvider);

  /**
   * Whether the project has any tests to run.
   *
   * Vitest ships embedded in `alepha`, so it is not a project dependency and
   * cannot be detected that way. Gating on a `test/` directory alone missed
   * the framework's own co-located convention (`src/**\/*.spec.ts`), such a
   * project got a green `alepha verify` having executed zero tests, which is
   * worse than no verification at all because it reports success.
   */
  protected async hasTests(root: string): Promise<boolean> {
    if (await this.utils.exists(root, "test")) {
      return true;
    }

    // A missing `src/` yields no entries rather than an error: `ls` is a raw
    // readdir and throws ENOENT.
    const entries = await this.fs
      .ls(this.fs.join(root, "src"), { recursive: true })
      .catch(() => [] as string[]);

    return entries.some((entry) => /\.spec\.(ts|tsx|js|jsx)$/.test(entry));
  }

  /**
   * Run a series of verification commands to ensure code quality and correctness.
   *
   * This command runs the following checks in order:
   * - Clean the project
   * - Format and lint the code (oxlint then oxfmt, one pass)
   * - Check the conventions (`alepha check`), unless the config says
   *   `check: false`
   * - Type check the code
   * - Run tests (skipped when the project has no spec files)
   * - Check database migrations (always; returns cleanly with no database)
   * - Build the project (skipped for Expo projects)
   * - Run the browser tests (skipped when the project has none)
   * - Clean the project again
   */
  protected async runVerifyTask(
    run: RunnerMethod,
    task: VerifyTask,
  ): Promise<void> {
    if (typeof task === "string") {
      await run(task);
    } else {
      await run(task.run, { alias: task.name });
    }
  }

  /**
   * The steps this project's verification runs, in order.
   */
  protected async tasks(root: string): Promise<VerifyTask[]> {
    const cfg = this.alepha.store.get(verifyOptions) ?? {};

    if (cfg.steps) {
      return cfg.steps;
    }

    const tasks: VerifyTask[] = [...(cfg.before ?? [])];

    if (cfg.clean !== false) {
      tasks.push("alepha clean");
    }

    if (cfg.lint !== false) {
      tasks.push("alepha lint");
    }

    // Between lint and typecheck: a convention finding is cheaper to read
    // than a type error, and often explains one. On in every app, an
    // upgraded one included, with no key to opt in: only `check: false`
    // (or `verify.check: false`) removes the step, and `alepha check` typed
    // by hand still runs.
    if (
      cfg.check !== false &&
      this.alepha.store.get(checkOptions)?.enabled !== false
    ) {
      tasks.push("alepha check");
    }

    if (cfg.typecheck !== false) {
      tasks.push("alepha typecheck");
    }

    if (cfg.test !== false && (await this.hasTests(root))) {
      tasks.push("alepha test");
    }

    // Unconditional on purpose. This used to be gated on a `migrations/`
    // directory existing, which inverted the check: a project that had
    // generated migrations was verified, and one with entities and no
    // migrations at all (the state that ships a server which boots green
    // and 500s on its first query) was waved through. The command itself
    // returns cleanly when the app has no database, so there is nothing
    // left for a gate to protect.
    if (cfg.migrations !== false) {
      tasks.push("alepha db migrations check");
    }

    const isExpo = await this.pm.hasExpo(root);
    if (cfg.build !== false && !isExpo) {
      tasks.push("alepha build");
    }

    // After the build, which it then reuses, and before the last clean.
    if (cfg.e2e !== false && !isExpo && (await this.e2e.hasSpecs(root))) {
      tasks.push("alepha e2e");
    }

    if (cfg.clean !== false) {
      tasks.push("alepha clean");
    }

    tasks.push(...(cfg.after ?? []));

    return tasks;
  }

  public readonly verify = $command({
    name: "verify",
    description: "Verify the Alepha project",
    progress: true,
    handler: async ({ root, run }) => {
      const tasks = await this.tasks(root);
      run.plan(tasks.map((it) => (typeof it === "string" ? it : it.name)));
      for (const task of tasks) {
        await this.runVerifyTask(run, task);
      }
    },
  });
}
