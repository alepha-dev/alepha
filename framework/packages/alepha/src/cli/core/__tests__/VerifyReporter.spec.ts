import { gzipSync } from "node:zlib";

import { Alepha } from "alepha";
import { CliProvider, Runner } from "alepha/command";
import { DateTimeProvider } from "alepha/datetime";
import {
  FileSystemProvider,
  MemoryFileSystemProvider,
  MemoryShellProvider,
  ShellProvider,
} from "alepha/system";
import { describe, expect, it } from "vitest";

import { defineConfig } from "../../config/defineConfig.ts";
import { VerifyCommand } from "../commands/verify.ts";
import type { VerifyReport } from "../schemas/verifyReportSchema.ts";
import { VerifyReporter } from "../services/VerifyReporter.ts";
import {
  type WorkspaceAppConfig,
  WorkspaceApps,
} from "../services/WorkspaceApps.ts";
import {
  type WorkspacePackOptions,
  type WorkspacePackResult,
  WorkspacePacker,
} from "../services/WorkspacePacker.ts";

const FILE = "/app/node_modules/.alepha/verify-report.json";

/**
 * `tar` runs in a shell, which is the memory one here.
 */
class FakePacker extends WorkspacePacker {
  public readonly calls: WorkspacePackOptions[] = [];

  public override async pack(
    options: WorkspacePackOptions,
  ): Promise<WorkspacePackResult> {
    this.calls.push(options);
    const outputPath = `${options.output}/report-latest.tar.zst`;
    await this.fs.writeFile(outputPath, "x".repeat(700));
    return { filename: "report-latest.tar.zst", outputPath };
  }
}

describe("VerifyReporter", () => {
  const create = (
    config: Parameters<typeof defineConfig>[0] = {},
    apps: Record<string, WorkspaceAppConfig> = {},
  ) => {
    class FakeWorkspace extends WorkspaceApps {
      public override async workspaces() {
        return Object.keys(apps);
      }
      public override async readConfig(app: string) {
        return apps[app.replace("/app/", "")] ?? {};
      }
    }
    const alepha = Alepha.create({ env: { LOG_LEVEL: "silent" } })
      .with({ provide: FileSystemProvider, use: MemoryFileSystemProvider })
      .with({ provide: ShellProvider, use: MemoryShellProvider })
      .with({ provide: WorkspacePacker, use: FakePacker })
      .with({ provide: WorkspaceApps, use: FakeWorkspace });
    defineConfig(config)(alepha);
    const fs = alepha.inject(MemoryFileSystemProvider);
    const time = alepha.inject(DateTimeProvider);
    time.pause();

    /**
     * Writes a build, as a step of the run would.
     */
    const build = async (
      root: string,
      files: Record<string, string>,
      runtimes: Array<Record<string, string>> = [
        { runtime: "node", entry: "index.node.js" },
      ],
    ) => {
      for (const [path, content] of Object.entries(files)) {
        const target = `${root}/dist/${path}`;
        await fs.mkdir(target.slice(0, target.lastIndexOf("/")), {
          recursive: true,
        });
        await fs.writeFile(target, content);
      }
      await fs.mkdir(`${root}/dist`, { recursive: true });
      await fs.writeFile(
        `${root}/dist/manifest.json`,
        JSON.stringify({
          manifestVersion: 2,
          project: "acme",
          runtimes,
          resources: {
            hasDatabase: false,
            hasBucket: false,
            hasAnalytics: false,
            hasKV: false,
            hasQueue: false,
            hasCron: false,
            hasWebSocket: false,
          },
          crons: [],
          secrets: [],
          variables: [],
        }),
      );
    };

    return {
      alepha,
      fs,
      time,
      build,
      reporter: alepha.inject(VerifyReporter),
      packer: alepha.inject(WorkspacePacker) as FakePacker,
      run: alepha.inject(Runner).run,
      read: async () => JSON.parse(await fs.readTextFile(FILE)) as VerifyReport,
    };
  };

  const prepared = async (...args: Parameters<typeof create>) => {
    const it = create(...args);
    await it.fs.mkdir("/app", { recursive: true });
    return it;
  };

  it("files each step under its phase, and measures the whole run by the clock", async () => {
    const { reporter, run, time, read } = await prepared();

    await reporter.record({ root: "/app", enabled: true }, async () => {
      await run({
        name: "lint",
        handler: () => time.travel(2, "seconds"),
      });
      await run([
        { name: "typecheck portal", handler: () => time.travel(3, "seconds") },
        { name: "check:deps", handler: () => undefined },
      ]);
      await time.travel(1, "second");
    });

    const report = await read();
    expect(report.complete).toBe(true);
    expect(report.durationMs).toBe(6_000);
    expect(report.steps.map((it) => [it.name, it.phase])).toEqual([
      ["lint", "lint"],
      ["typecheck portal", "typecheck"],
      ["check:deps", "check"],
    ]);
    expect(report.steps[0]!.durationMs).toBe(2_000);
    expect(report.steps[1]!.durationMs).toBe(3_000);
    expect(report.apps).toEqual([]);
  });

  it("reads a phase from what runs, then from the name, and keeps the rest under their own", () => {
    const { reporter } = create();
    const phase = (command: string, name = command) =>
      reporter.phaseOf({ command, name });

    expect(phase("alepha lint")).toBe("lint");
    expect(phase("yarn check:conventions")).toBe("check");
    expect(phase("yarn check:migrations")).toBe("migrations");
    expect(phase("alepha db migrations check")).toBe("migrations");
    expect(phase("yarn test:bun")).toBe("test");
    expect(phase("CI=1 yarn workspace portal build")).toBe("build");
    expect(phase("yarn e2e-cli")).toBe("e2e");
    expect(phase("playwright test", "browsers")).toBe("e2e");
    expect(phase("alepha e2e", "apps/web: alepha e2e")).toBe("e2e");
    expect(phase("node run.ts", "e2e mobile")).toBe("e2e");
    // The command is right, whatever the name says.
    expect(phase("alepha build", "test image")).toBe("build");
    // Two phases in one line are neither.
    expect(phase("yarn build && yarn test", "everything")).toBeUndefined();
    expect(phase("alepha clean")).toBeUndefined();
    expect(phase("yarn")).toBeUndefined();
    expect(phase("node scripts/smoke.ts", "Smoke")).toBeUndefined();
  });

  it("sizes the build of a step before the next one deletes it", async () => {
    const { reporter, run, build, read, fs, packer } = await prepared({
      build: { sbom: true },
    });
    const js = "const a = 1;".repeat(200);

    await reporter.record({ root: "/app", enabled: true }, async () => {
      await run("alepha clean");
      await run({
        name: "alepha build",
        handler: async () => {
          await build("/app", {
            "public/assets/a.js": js,
            "public/assets/a.js.map": "{}",
            "public/assets/b.js": "b",
            "public/assets/a.css": "a{}",
            "index.node.js": "12345",
            "server/node/chunk.js": "123",
            "server/node/chunk.js.map": "1234567",
            "sbom.cdx.json": JSON.stringify({ components: [{}, {}, {}] }),
          });
        },
      });
      await run({
        name: "clean",
        handler: () => fs.rm("/app/dist", { recursive: true }),
      });
    });

    const gzip = (text: string) => gzipSync(text, { level: 9 }).byteLength;
    expect((await read()).apps).toEqual([
      {
        app: "acme",
        clientJs: gzip(js) + gzip("b"),
        clientChunks: 2,
        clientCss: gzip("a{}"),
        server: 8,
        packed: 700,
        dependencies: 3,
      },
    ]);
    // The archive went to a folder that is gone.
    expect(await fs.exists(packer.calls[0]!.output!)).toBe(false);
  });

  it("counts the first runtime's slice only, and leaves out what a build does not have", async () => {
    const { reporter, run, build, read } = await prepared();

    await reporter.record({ root: "/app", enabled: true }, async () => {
      await run({
        name: "build",
        handler: () =>
          build(
            "/app",
            {
              "index.node.js": "1",
              "server/node/a.js": "12",
              "index.bun.js": "1234",
              "server/bun/a.js": "12345678",
            },
            [
              { runtime: "node", entry: "index.node.js" },
              { runtime: "bun", entry: "index.bun.js" },
            ],
          ),
      });
    });

    expect((await read()).apps).toEqual([
      { app: "acme", server: 3, packed: 700 },
    ]);
  });

  it("sizes every app of a workspace, and a second build of one under its own name", async () => {
    const { reporter, run, build, read, time, packer, fs } = await prepared(
      {},
      { "apps/portal": {}, "apps/mobile": {} },
    );
    for (const app of ["portal", "mobile"]) {
      await fs.mkdir(`/app/apps/${app}`, { recursive: true });
      await fs.writeFile(`/app/apps/${app}/alepha.config.ts`, "");
    }
    // A build left by an earlier run is none of this one's.
    await build("/app/apps/mobile", { "index.node.js": "old" });
    await time.travel(1, "second");
    await reporter.record({ root: "/app", enabled: true }, async () => {
      // A spec that builds an app to try it.
      await run({
        name: "test",
        handler: () => build("/app/apps/portal", { "index.node.js": "123" }),
      });
      await time.travel(1, "second");
      await run({
        name: "build portal",
        handler: () => build("/app/apps/portal", { "index.node.js": "12345" }),
      });
      await time.travel(1, "second");
      await run({
        name: "build for Cloudflare portal",
        handler: () =>
          build("/app/apps/portal", { "index.node.js": "1234567" }),
      });
      await time.travel(1, "second");
      await run({
        name: "e2e portal",
        handler: () => build("/app/apps/portal", { "index.node.js": "1" }),
      });
      await run({ name: "e2e mobile", handler: () => undefined });
    });

    const report = await read();
    expect(report.steps.map((it) => [it.name, it.phase])).toEqual([
      ["test", "test"],
      ["build portal", "build"],
      ["build for Cloudflare portal", undefined],
      ["e2e portal", "e2e"],
      ["e2e mobile", "e2e"],
    ]);
    expect(report.apps).toEqual([
      { app: "apps/portal", server: 5, packed: 700 },
      {
        app: "apps/portal",
        build: "build for Cloudflare portal",
        server: 7,
        packed: 700,
      },
    ]);
    expect(packer.calls[0]).toMatchObject({
      root: "/app/apps/portal",
      dist: "dist",
    });
  });

  it("leaves a report that is not complete when a step fails", async () => {
    const { reporter, run, read } = await prepared();

    await expect(
      reporter.record({ root: "/app", enabled: true }, async () => {
        await run({ name: "lint", handler: () => undefined });
        await run({
          name: "test",
          handler: () => {
            throw new Error("red");
          },
        });
      }),
    ).rejects.toThrow("Task 'test' failed");

    const report = await read();
    expect(report.complete).toBe(false);
    expect(report.steps.map((it) => it.name)).toEqual(["lint"]);
  });

  it("writes nothing when it is not asked to", async () => {
    const { reporter, run, fs } = await prepared();
    await reporter.record({ root: "/app" }, async () => {
      await run({ name: "lint", handler: () => undefined });
    });
    expect(await fs.exists(FILE)).toBe(false);
  });

  it("alepha verify --report takes the phase a custom step declares", async () => {
    const { alepha, read, fs } = await prepared({
      verify: {
        steps: [
          "alepha lint",
          { name: "Smoke", run: "node smoke.ts", phase: "e2e" },
          { name: "Seed", run: "node seed.ts" },
        ],
      },
    });
    const verify = alepha.inject(VerifyCommand).verify;
    const cli = alepha.inject(CliProvider);

    await cli.run(verify, { root: "/app" });
    expect(await fs.exists(FILE)).toBe(false);

    await cli.run(verify, { root: "/app", argv: "--report" });
    expect((await read()).steps.map((it) => [it.name, it.phase])).toEqual([
      ["alepha lint", "lint"],
      ["Smoke", "e2e"],
      ["Seed", undefined],
    ]);
  });
});
