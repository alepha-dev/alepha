import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { promisify } from "node:util";
import { gzip } from "node:zlib";

import { $inject, $store } from "alepha";
import { type FinishedTask, Runner } from "alepha/command";
import { DateTimeProvider } from "alepha/datetime";
import { $logger } from "alepha/logger";
import { FileSystemProvider } from "alepha/system";

import { buildOptions } from "../atoms/buildOptions.ts";
import type {
  VerifyPhase,
  VerifyReport,
  VerifyReportApp,
} from "../schemas/verifyReportSchema.ts";
import { AssetWalker } from "./AssetWalker.ts";
import { BuildManifestReader } from "./BuildManifestReader.ts";
import { WorkspaceApps } from "./WorkspaceApps.ts";
import { WorkspacePacker } from "./WorkspacePacker.ts";

/**
 * One app the run may build.
 */
interface ReportedApp {
  name: string;
  root: string;
  dist: string;
  public: string;
  /**
   * When its manifest was last written, as last seen: a newer one means the
   * step that just ended built it.
   */
  manifestAt?: number;
  built: boolean;
}

/**
 * Records a verification run: how long each step took and how big each build
 * is, in one JSON file. `alepha verify --report` uses it, and so can a
 * repository's own `verify`:
 *
 * ```ts
 * handler: ({ run, flags, root }) =>
 *   this.reporter.record({ root, enabled: flags.report }, async () => {
 *     await run("yarn lint");
 *     await run("yarn build");
 *   }),
 * ```
 *
 * The durations are the ones `run` measures. The sizes are read right after
 * the step that wrote the build, since a later one may delete it, and the time
 * that takes counts nowhere.
 */
export class VerifyReporter {
  /**
   * Under the folder the command was typed in. Not in `dist`, which `clean`
   * deletes.
   */
  public static readonly FILE = "node_modules/.alepha/verify-report.json";

  protected readonly log = $logger();
  protected readonly build = $store(buildOptions);
  protected readonly dateTime = $inject(DateTimeProvider);
  protected readonly fs = $inject(FileSystemProvider);
  protected readonly runner = $inject(Runner);
  protected readonly apps = $inject(WorkspaceApps);
  protected readonly assets = $inject(AssetWalker);
  protected readonly manifests = $inject(BuildManifestReader);
  protected readonly packer = $inject(WorkspacePacker);
  protected readonly gzip = promisify(gzip);

  protected readonly declared = new Map<string, VerifyPhase>();

  /**
   * Runs `steps`, and writes the report of what they ran when `enabled`.
   *
   * The file of an earlier run is removed first, and a run that fails leaves
   * one that says it is not complete.
   */
  public async record(
    options: { root: string; enabled?: boolean },
    steps: () => Promise<void>,
  ): Promise<void> {
    if (!options.enabled) {
      await steps();
      return;
    }

    const { root } = options;
    const path = this.fs.join(root, VerifyReporter.FILE);
    const startedAt = this.dateTime.nowMillis();
    await this.fs.rm(path, { force: true });

    this.declared.clear();
    const apps = await this.reported(root);
    const report: VerifyReport = {
      version: 1,
      complete: false,
      startedAt: new Date(startedAt).toISOString(),
      durationMs: 0,
      steps: [],
      apps: [],
    };
    // Looking for the apps is no part of the run either.
    let measuring = this.dateTime.nowMillis() - startedAt;
    const stop = this.runner.observe({
      finished: async (tasks) => {
        const from = this.dateTime.nowMillis();
        await this.finished(tasks, apps, report);
        measuring += this.dateTime.nowMillis() - from;
      },
    });

    try {
      await steps();
      report.complete = true;
    } finally {
      stop();
      report.durationMs = Math.max(
        0,
        this.dateTime.nowMillis() - startedAt - measuring,
      );
      await this.fs.mkdir(this.fs.join(path, ".."), { recursive: true });
      await this.fs.writeFile(path, `${JSON.stringify(report, null, 2)}\n`);
      // The figures go in the log too: a runner's disk is gone after the job.
      this.log.info(`Report: ${VerifyReporter.FILE}\n${this.print(report)}`);
    }
  }

  /**
   * The phases a config gives its steps, by name.
   */
  public setPhases(steps: Array<{ name: string; phase?: VerifyPhase }>): void {
    for (const { name, phase } of steps) {
      if (phase) this.declared.set(name, phase);
    }
  }

  /**
   * The phase of a step: the one it declares, else what it runs, else its
   * name. Undefined when none says it.
   */
  public phaseOf(step: {
    name: string;
    command?: string;
  }): VerifyPhase | undefined {
    return (
      this.declared.get(step.name) ??
      this.phaseOfCommand(step.command ?? "") ??
      // `apps/web: smoke` says nothing with its app, and `e2e mobile` does.
      this.phaseOfWord(
        step.name
          .replace(/^\S+: /, "")
          .trim()
          .split(/\s+/)[0] ?? "",
      )
    );
  }

  /**
   * What a shell command runs, past the package manager that launches it. A
   * line of several commands has a phase only when they agree.
   */
  protected phaseOfCommand(command: string): VerifyPhase | undefined {
    const phases = new Set(
      command.split(/&&|\|\||;/).map((part) => {
        const words = part.trim().split(/\s+/);
        while (
          words[0] &&
          (VerifyReporter.LAUNCHERS.has(words[0]) || /^\w+=/.test(words[0]))
        ) {
          const word = words.shift();
          // `yarn workspace web build`: the name of the workspace too.
          if (word === "workspace" || word === "w") words.shift();
        }
        const two = `${words[0]} ${words[1]}`;
        if (two === "db migrations") return "migrations";
        if (two === "playwright test") return "e2e";
        return this.phaseOfWord(words[0] ?? "");
      }),
    );
    return phases.size === 1 ? [...phases][0] : undefined;
  }

  protected static readonly LAUNCHERS = new Set([
    "yarn",
    "npm",
    "pnpm",
    "bun",
    "npx",
    "bunx",
    "run",
    "exec",
    "workspace",
    "w",
    "alepha",
  ]);

  protected phaseOfWord(word: string): VerifyPhase | undefined {
    const it = word.toLowerCase();
    if (/^(check:)?migrations?$/.test(it)) return "migrations";
    if (/^e2e\b/.test(it)) return "e2e";
    // `test:bun`, `check:deps`: a script of that phase.
    switch (it.split(":")[0]) {
      case "lint":
      case "fmt":
      case "format":
        return "lint";
      case "check":
        return "check";
      case "typecheck":
      case "tsc":
        return "typecheck";
      case "test":
      case "vitest":
        return "test";
      case "build":
        return "build";
      default:
        return undefined;
    }
  }

  /**
   * The apps whose builds are watched: those of the workspace, or the project
   * itself.
   */
  protected async reported(root: string): Promise<ReportedApp[]> {
    const found = await this.apps.apps(root, { lenient: true });
    const apps: ReportedApp[] =
      found.length > 0
        ? found.map((it) => ({
            name: it.name,
            root: it.root,
            dist: it.config.build?.output?.dist ?? "dist",
            public: it.config.build?.output?.public ?? "public",
            built: false,
          }))
        : [
            {
              name: "",
              root,
              dist: this.build.output?.dist ?? "dist",
              public: this.build.output?.public ?? "public",
              built: false,
            },
          ];
    for (const app of apps) {
      app.manifestAt = await this.manifestAt(app);
    }
    return apps;
  }

  protected async manifestAt(app: ReportedApp): Promise<number | undefined> {
    const path = this.fs.join(app.root, app.dist, "manifest.json");
    if (!(await this.fs.exists(path))) return undefined;
    return (await this.fs.stat(path)).mtimeMs;
  }

  /**
   * Files the steps that just ended, and the sizes of what they built.
   */
  protected async finished(
    tasks: FinishedTask[],
    apps: ReportedApp[],
    report: VerifyReport,
  ): Promise<void> {
    const steps = tasks.map((it) => ({
      name: it.name,
      phase: this.phaseOf(it),
      durationMs: Math.round(it.durationMs),
    }));

    for (const app of apps) {
      const manifestAt = await this.manifestAt(app);
      const written = manifestAt !== undefined && manifestAt !== app.manifestAt;
      app.manifestAt = manifestAt;
      if (!written) continue;

      // In a group, the step that names the app.
      const step =
        steps.find(
          (it) => it.phase === "build" && it.name.includes(app.name),
        ) ??
        steps.find((it) => it.phase === "build") ??
        steps[0]!;
      // A spec that builds an app to try it: a fixture, not a build of the
      // verification.
      if (step.phase === "test") continue;
      const again = app.built;
      app.built = true;
      if (again) {
        // The browser tests of an app may build it again: not a measure.
        if (step.phase !== undefined && step.phase !== "build") continue;
        // Another runtime, say: its time is not the main build's either.
        step.phase = undefined;
      }
      const sizes = await this.sizes(app);
      if (sizes) {
        report.apps.push(again ? { ...sizes, build: step.name } : sizes);
      }
    }

    for (const { name, phase, durationMs } of steps) {
      report.steps.push({ name, ...(phase && { phase }), durationMs });
    }
  }

  /**
   * What an app's build weighs. A build that cannot be read fails no
   * verification: its figures are left out.
   */
  protected async sizes(
    app: ReportedApp,
  ): Promise<VerifyReportApp | undefined> {
    const dist = this.fs.join(app.root, app.dist);
    try {
      const manifest = await this.manifests.read(
        this.fs.join(dist, "manifest.json"),
      );
      const files = await this.assets.walk(dist);
      const client = files.filter((it) => it.startsWith(`${app.public}/`));
      const js = client.filter((it) => it.endsWith(".js"));
      const css = client.filter((it) => it.endsWith(".css"));
      const [first] = manifest.runtimes;
      const server = files.filter(
        (it) =>
          it.endsWith(".js") &&
          !it.startsWith(`${app.public}/`) &&
          (manifest.runtimes.length === 1 ||
            it === first?.entry ||
            it.startsWith(`server/${first?.runtime}/`)),
      );
      const packed = await this.packed(app);
      const dependencies = await this.dependencies(dist);
      return {
        app: app.name || manifest.project,
        ...(js.length > 0 && {
          clientJs: await this.zipped(dist, js),
          clientChunks: js.length,
        }),
        ...(css.length > 0 && { clientCss: await this.zipped(dist, css) }),
        ...(server.length > 0 && { server: await this.raw(dist, server) }),
        ...(packed !== undefined && { packed }),
        ...(dependencies !== undefined && { dependencies }),
      };
    } catch (error) {
      this.log.warn(`The build of ${app.name || app.root} is not measured`, {
        error,
      });
      return undefined;
    }
  }

  protected async zipped(dist: string, files: string[]): Promise<number> {
    let total = 0;
    for (const file of files) {
      const content = await this.fs.readFile(this.fs.join(dist, file));
      total += (await this.gzip(content, { level: 9 })).byteLength;
    }
    return total;
  }

  protected async raw(dist: string, files: string[]): Promise<number> {
    let total = 0;
    for (const file of files) {
      total += (await this.fs.stat(this.fs.join(dist, file))).size;
    }
    return total;
  }

  /**
   * The archive's size, or none for an app `alepha pack` refuses.
   */
  protected async packed(app: ReportedApp): Promise<number | undefined> {
    const output = this.fs.join(tmpdir(), `alepha-report-${randomUUID()}`);
    try {
      await this.fs.mkdir(output, { recursive: true });
      const { outputPath } = await this.packer.pack({
        root: app.root,
        dist: app.dist,
        name: "report",
        output,
      });
      return (await this.fs.stat(outputPath)).size;
    } catch (error) {
      this.log.warn(`${app.name || app.root} has no packed size`, { error });
      return undefined;
    } finally {
      await this.fs.rm(output, { recursive: true, force: true });
    }
  }

  protected async dependencies(dist: string): Promise<number | undefined> {
    const path = this.fs.join(dist, "sbom.cdx.json");
    if (!(await this.fs.exists(path))) return undefined;
    const sbom = await this.fs.readJsonFile<{ components?: unknown[] }>(path);
    return sbom.components?.length ?? 0;
  }

  protected print(report: VerifyReport): string {
    const seconds = (ms: number) => `${(ms / 1000).toFixed(1)}s`;
    const kilobytes = (bytes?: number) =>
      bytes === undefined ? "-" : `${(bytes / 1024).toFixed(1)} KB`;
    return [
      `  ${report.complete ? "whole run" : "failed after"}  ${seconds(report.durationMs)}`,
      ...report.steps.map(
        (it) =>
          `  ${(it.phase ?? "-").padEnd(10)}  ${seconds(it.durationMs).padStart(8)}  ${it.name}`,
      ),
      ...report.apps.map(
        (it) =>
          `  ${it.app}${it.build ? ` (${it.build})` : ""}: client JS ${kilobytes(it.clientJs)} in ${it.clientChunks ?? "-"} chunks, CSS ${kilobytes(it.clientCss)}, server ${kilobytes(it.server)}, packed ${kilobytes(it.packed)}, ${it.dependencies ?? "-"} dependencies`,
      ),
    ].join("\n");
  }
}
