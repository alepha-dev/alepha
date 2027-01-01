import { $inject, Alepha, type State, z } from "alepha";
import { $command, Runner } from "alepha/command";
import { FileSystemProvider } from "alepha/system";

import { checkOptions } from "../atoms/checkOptions.ts";
import {
  type VerifyOptions,
  type VerifyTask,
  verifyOptions,
} from "../atoms/verifyOptions.ts";
import type { VerifyPhase } from "../schemas/verifyReportSchema.ts";
import { AlephaCliUtils } from "../services/AlephaCliUtils.ts";
import { E2eRunner } from "../services/E2eRunner.ts";
import { PackageManagerUtils } from "../services/PackageManagerUtils.ts";
import { ToolchainResolver } from "../services/ToolchainResolver.ts";
import { VerifyReporter } from "../services/VerifyReporter.ts";
import { type WorkspaceApp, WorkspaceApps } from "../services/WorkspaceApps.ts";

/**
 * A step as it runs: its name, its command, and the app it runs in when that
 * is not the folder `alepha verify` was typed in.
 */
interface VerifyStep {
  name: string;
  run: string;
  root?: string;
  phase?: VerifyPhase;
}

export class VerifyCommand {
  protected readonly utils = $inject(AlephaCliUtils);
  protected readonly e2e = $inject(E2eRunner);
  protected readonly pm = $inject(PackageManagerUtils);
  protected readonly alepha = $inject(Alepha);
  protected readonly fs = $inject(FileSystemProvider);
  protected readonly workspace = $inject(WorkspaceApps);
  protected readonly toolchain = $inject(ToolchainResolver);
  protected readonly runner = $inject(Runner);
  protected readonly reporter = $inject(VerifyReporter);

  /**
   * Whether the project has any tests to run.
   *
   * The test runner comes with `alepha`, so it is not a project dependency and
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
   * The steps this project's verification runs, in order:
   *
   * - Clean the project
   * - Format and lint the code (one pass), and in Lore CI fail when that
   *   rewrote a file
   * - Check the conventions (`alepha check`), unless the config says
   *   `check: false`
   * - Type check the code
   * - Run tests (skipped when the project has no spec files)
   * - Check database migrations (always; returns cleanly with no database)
   * - Build the project (skipped for Expo projects)
   * - Run the browser tests (skipped when the project has none)
   * - Clean the project again
   *
   * At the root of a workspace, {@link workspaceSteps} says which of them run
   * in each app instead.
   */
  protected async steps(root: string): Promise<VerifyStep[]> {
    const cfg = this.alepha.store.get(verifyOptions) ?? {};

    if (cfg.steps) {
      return cfg.steps.map((it) => this.toStep(it));
    }

    const apps = await this.workspace.apps(root);
    const steps =
      apps.length > 0
        ? await this.workspaceSteps(root, cfg, apps)
        : await this.projectSteps(root, cfg);

    return [
      ...(cfg.before ?? []).map((it) => this.toStep(it)),
      ...steps,
      ...(cfg.after ?? []).map((it) => this.toStep(it)),
    ];
  }

  protected async projectSteps(
    root: string,
    cfg: VerifyOptions,
  ): Promise<VerifyStep[]> {
    const steps: VerifyStep[] = [];
    const isExpo = await this.pm.hasExpo(root);

    if (cfg.clean !== false) {
      steps.push(this.toStep("alepha clean"));
    }

    steps.push(...this.lintSteps(cfg));

    if (cfg.typecheck !== false) {
      steps.push(this.toStep("alepha typecheck"));
    }

    steps.push(...(await this.testSteps(root, cfg)));

    // Unconditional on purpose. This used to be gated on a `migrations/`
    // directory existing, which inverted the check: a project that had
    // generated migrations was verified, and one with entities and no
    // migrations at all (the state that ships a server which boots green
    // and 500s on its first query) was waved through. The command itself
    // returns cleanly when the app has no database, so there is nothing
    // left for a gate to protect.
    if (cfg.migrations !== false) {
      steps.push(this.toStep("alepha db migrations check"));
    }

    if (cfg.build !== false && !isExpo) {
      steps.push(this.toStep("alepha build"));
    }

    // After the build, which it then reuses, and before the last clean.
    if (cfg.e2e !== false && !isExpo && (await this.e2e.hasSpecs(root))) {
      steps.push(this.toStep("alepha e2e"));
    }

    if (cfg.clean !== false) {
      steps.push(this.toStep("alepha clean"));
    }

    return steps;
  }

  /**
   * The root of a workspace has no code of its own: lint, check and the tests
   * run once, there, for the whole repository, and what needs an app runs in
   * each app. An app's own `verify` turns a step off for it.
   *
   * One step for every app before the next step: a type error in the last app
   * costs less than the build of the first one.
   */
  protected async workspaceSteps(
    root: string,
    cfg: VerifyOptions,
    apps: WorkspaceApp[],
  ): Promise<VerifyStep[]> {
    // Before the first step, not at the first app that disagrees with the root.
    for (const app of apps) {
      await this.toolchain.resolve(app.root);
    }

    const inApps = (
      key: "clean" | "typecheck" | "migrations" | "build" | "e2e",
      command: string,
      among = apps,
    ) =>
      among
        .filter(
          (app) => cfg[key] !== false && app.config.verify?.[key] !== false,
        )
        .map((app) => this.toStep(command, app));

    const built: WorkspaceApp[] = [];
    const browsed: WorkspaceApp[] = [];
    for (const app of apps) {
      if (await this.pm.hasExpo(app.root)) {
        continue;
      }
      built.push(app);
      const dir = app.config.e2e?.dir ?? E2eRunner.DIR;
      if (await this.e2e.hasSpecs(app.root, dir)) {
        browsed.push(app);
      }
    }

    return [
      ...inApps("clean", "alepha clean"),
      ...this.lintSteps(cfg),
      ...inApps("typecheck", "alepha typecheck", [
        ...(await this.typedPackages(root, apps)),
        ...apps,
      ]),
      ...(await this.testSteps(root, cfg)),
      ...inApps("migrations", "alepha db migrations check"),
      ...inApps("build", "alepha build", built),
      ...inApps("e2e", "alepha e2e", browsed),
      ...inApps("clean", "alepha clean"),
    ];
  }

  /**
   * The workspaces that are no app and have a `tsconfig.json`: a type check
   * reports the files of its own folder only, so an app's says nothing of the
   * packages it imports.
   */
  protected async typedPackages(
    root: string,
    apps: WorkspaceApp[],
  ): Promise<WorkspaceApp[]> {
    const packages: WorkspaceApp[] = [];
    for (const name of await this.ownWorkspaces(root)) {
      const folder = this.fs.join(root, name);
      if (
        !apps.some((app) => app.name === name) &&
        (await this.utils.exists(folder, "tsconfig.json"))
      ) {
        packages.push({ name, root: folder, config: {} });
      }
    }
    return packages;
  }

  /**
   * The workspaces of `root`, less the vendored packages (`.vendor/alepha`,
   * `.vendor/@alepha/*`): they carry their own monorepo's configs, which only
   * resolve upstream, and are checked where they are developed.
   *
   * The `vendor()` options are read by their atom's key, as `alepha typecheck`
   * does: `alepha/cli/vendor` imports `alepha/cli`. The default folder is left
   * out even when the root does not mount `vendor()`.
   */
  protected async ownWorkspaces(root: string): Promise<string[]> {
    const vendor = this.alepha.store.get(
      "alepha.cli.vendor.options" as keyof State,
    ) as { dir?: string } | undefined;
    const dir = (vendor?.dir ?? ".vendor")
      .replace(/^\.\//, "")
      .replace(/\/+$/, "");
    return (await this.workspace.workspaces(root)).filter(
      (name) => name !== dir && !name.startsWith(`${dir}/`),
    );
  }

  protected lintSteps(cfg: VerifyOptions): VerifyStep[] {
    const steps: VerifyStep[] = [];

    if (cfg.lint !== false) {
      steps.push(this.toStep("alepha lint"));
      // Lint rewrites what it can fix, so an unformatted commit passes. In CI
      // nobody commits the rewrite: it is a failure. Anywhere else the tree
      // may hold work in progress.
      if (this.runner.isLoreCi()) {
        steps.push(
          this.toStep({
            name: "lint rewrote nothing",
            run: "git diff --exit-code -- .",
          }),
        );
      }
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
      steps.push(this.toStep("alepha check"));
    }

    return steps;
  }

  protected async testSteps(
    root: string,
    cfg: VerifyOptions,
  ): Promise<VerifyStep[]> {
    if (cfg.test === false) {
      return [];
    }
    const roots = [
      root,
      ...(await this.ownWorkspaces(root)).map((it) => this.fs.join(root, it)),
    ];
    for (const it of roots) {
      if (await this.hasTests(it)) {
        return [this.toStep("alepha test")];
      }
    }
    return [];
  }

  protected toStep(task: VerifyTask, app?: WorkspaceApp): VerifyStep {
    const step = typeof task === "string" ? { name: task, run: task } : task;
    return app
      ? { ...step, name: `${app.name}: ${step.name}`, root: app.root }
      : step;
  }

  public readonly verify = $command({
    name: "verify",
    description: "Verify the Alepha project",
    progress: true,
    flags: z.object({
      report: z
        .boolean()
        .describe(
          `Write each step's duration and each app's build sizes to ${VerifyReporter.FILE}`,
        )
        .optional(),
    }),
    handler: async ({ root, run, flags }) => {
      await this.reporter.record({ root, enabled: flags.report }, async () => {
        const steps = await this.steps(root);
        this.reporter.setPhases(steps);
        run.plan(steps.map((it) => it.name));
        for (const step of steps) {
          await run(step.run, { alias: step.name, root: step.root });
        }
      });
    },
  });
}
