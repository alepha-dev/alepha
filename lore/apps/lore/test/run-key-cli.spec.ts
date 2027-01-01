import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

import { AlephaLoreCli } from "@alepha/lore/cli";
import { ProjectCapabilityController, RunKeyService } from "@lore/core/api";
import {
  buildReports,
  hostJobs,
  machineProjects,
  machines,
} from "@lore/core/schemas";
import { CoreTestEntities, createTestProject } from "@lore/core/testing";
import { ReleaseController } from "@lore/plan/api";
import { StackController } from "@lore/ship/api";
import { stackDeployments } from "@lore/ship/schemas";
import { Alepha, AlephaError } from "alepha";
import { AlephaApiUsers } from "alepha/api/users";
import {
  CliProvider,
  ConsoleOutputProvider,
  MemoryOutputProvider,
} from "alepha/command";
import { AlephaEmail } from "alepha/email";
import { AlephaMcp } from "alepha/mcp";
import { $repository, AlephaOrm } from "alepha/orm";
import { AlephaSecurity } from "alepha/security";
import { AlephaServer, NodeHttpServerProvider } from "alepha/server";
import {
  FileSystemProvider,
  NodeFileSystemProvider,
  NodeShellProvider,
  ShellProvider,
} from "alepha/system";
import { afterEach, beforeEach, describe, it } from "vitest";

import { bootLore } from "./fixtures/bootLore.ts";

const execFileAsync = promisify(execFile);

class Rows {
  machines = $repository(machines);
  loans = $repository(machineProjects);
  stackDeployments = $repository(stackDeployments);
  buildReports = $repository(buildReports);
  hostJobs = $repository(hostJobs);
}

/**
 * The `lore` commands a CI pipeline runs, through the CLI itself, holding a
 * run key as `LORE_API_KEY` (#Q5969). `run-keys.spec.ts` calls the API with
 * `fetch`, which never asks for the action registry; the CLI does, first.
 *
 * Two containers: the CLI's `$env` reads `LORE_URL` when it is created, and
 * the port is known once the server has started.
 */
describe("the lore CLI with a run key", () => {
  let alepha: Alepha;
  let cli: Alepha;
  let dir: string;
  let owner: { id: string; roles: string[] };
  let project: Awaited<ReturnType<typeof createTestProject>>;
  let jobId: string;
  let other: Awaited<ReturnType<typeof createTestProject>>;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "lore-run-key-"));
    alepha = Alepha.create({
      env: { LOG_LEVEL: "error", SERVER_PORT: 0, DATABASE_URL: ":memory:" },
    });
    alepha.with(AlephaOrm);
    alepha.with(AlephaServer);
    alepha.with(AlephaSecurity);
    alepha.with(AlephaEmail);
    alepha.with(AlephaApiUsers);
    alepha.with(AlephaMcp);
    bootLore(alepha, ["api", "mcp"]);
    alepha.inject(CoreTestEntities);
    alepha.inject(Rows);
    await alepha.start();

    project = await createTestProject(alepha, { title: "Acme" });
    other = await createTestProject(alepha, {
      title: "Other",
      createdBy: project.createdBy,
    });
    owner = { id: project.createdBy, roles: ["user"] };

    jobId = crypto.randomUUID();
    const token = await alepha.inject(RunKeyService).mint({
      id: jobId,
      projectId: project.id,
      kind: "ci",
      status: "running",
      startedBy: project.createdBy,
      queuedAt: new Date().toISOString(),
      input: { timeoutSeconds: 600 },
    } as never);

    // The checkout a job works in: one commit, a build, a test report.
    const git = (...args: string[]) => execFileAsync("git", args, { cwd: dir });
    await writeFile(join(dir, "package.json"), '{"name":"acme"}');
    await git("init", "-q", "-b", "main");
    await git("add", "package.json");
    await git(
      "-c",
      "user.name=CI",
      "-c",
      "user.email=ci@example.app",
      "commit",
      "-qm",
      "init",
    );
    await mkdir(join(dir, "dist"));
    await writeFile(join(dir, "dist/index.js"), "export {};");
    await writeFile(
      join(dir, "dist/manifest.json"),
      JSON.stringify({
        manifestVersion: 2,
        project: "acme",
        runtimes: [{ runtime: "node", entry: "index.js" }],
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
    await mkdir(join(dir, "coverage"));
    const pct = { pct: 80 };
    await writeFile(
      join(dir, "coverage/coverage-summary.json"),
      JSON.stringify({
        total: { lines: pct, statements: pct, functions: pct, branches: pct },
      }),
    );
    await writeFile(
      join(dir, "coverage/test-results.json"),
      JSON.stringify({
        numTotalTests: 3,
        numPassedTests: 3,
        numFailedTests: 0,
        numPendingTests: 0,
        startTime: 1,
        testResults: [],
      }),
    );

    cli = Alepha.create({
      env: {
        LOG_LEVEL: "error",
        LORE_API_KEY: token,
        LORE_URL: alepha.inject(NodeHttpServerProvider).hostname,
        LORE_PROJECT: project.slug,
        HOME: dir,
        // The machine running this spec may be a CI of its own.
        GITHUB_SHA: "",
        GITHUB_REF_NAME: "",
        GITHUB_EVENT_PATH: "",
        GITHUB_OUTPUT: "",
      },
    })
      .with({ provide: FileSystemProvider, use: NodeFileSystemProvider })
      .with({ provide: ShellProvider, use: NodeShellProvider })
      .with({ provide: ConsoleOutputProvider, use: MemoryOutputProvider })
      .with(AlephaLoreCli);
  });

  afterEach(async () => {
    await cli.stop();
    await alepha.stop();
    await rm(dir, { recursive: true, force: true });
  });

  const run = async (path: string, argv: string[] = []): Promise<string> => {
    const [subject, verb] = path.split(" ");
    const command = cli
      .primitives<any>("$command")
      .find((it) => it.name === subject && it.hasChildren)
      ?.children.find((it: any) => it.name === verb);
    if (!command) {
      throw new AlephaError(`No command ${path}`);
    }
    const out = cli.inject(MemoryOutputProvider);
    out.clear();
    await cli.inject(CliProvider).run(command, { argv, root: dir });
    return out.text;
  };

  it("pushes an artifact", async ({ expect }) => {
    await run("artifacts push", ["--app", "acme", "--tag", "latest"]);

    expect(await run("artifacts list")).toContain("acme@latest");
  });

  it("pushes a quality report", async ({ expect }) => {
    await expect(run("quality push")).resolves.toBeDefined();
  });

  it("pushes a build report, filed under the job's machine (#Q6817)", async ({
    expect,
  }) => {
    const rows = alepha.inject(Rows);
    const machine = await rows.machines.create({
      projectId: project.id,
      createdBy: project.createdBy,
      slug: "builder",
    });
    await rows.hostJobs.create({
      id: jobId,
      projectId: project.id,
      machineId: machine.id,
      kind: "ci",
      status: "running",
      input: { timeoutSeconds: 600 },
      queuedAt: new Date().toISOString(),
    });
    await mkdir(join(dir, "node_modules/.alepha"), { recursive: true });
    await writeFile(
      join(dir, "node_modules/.alepha/verify-report.json"),
      JSON.stringify({
        version: 1,
        complete: true,
        startedAt: "2027-01-01T03:00:00.000Z",
        durationMs: 1000,
        steps: [{ name: "alepha lint", phase: "lint", durationMs: 900 }],
        apps: [],
      }),
    );

    await run("build push", ["--machine", "elsewhere"]);

    expect(await rows.buildReports.findMany({})).toMatchObject([
      { projectId: project.id, durationMs: 1000, machine: "builder" },
    ]);
  });

  it("checks, reads and publishes a release", async ({ expect }) => {
    const releases = alepha.inject(ReleaseController);
    await releases.createRelease.fetch(
      {
        params: { projectId: project.id },
        body: { title: "First", tag: "0.1.0" },
      } as never,
      { user: owner },
    );

    await run("releases check", ["--tag", "0.1.0"]);
    await run("releases changelog", ["--tag", "0.1.0"]);
    await run("releases publish", ["--tag", "0.1.0"]);

    const { data } = await releases.getReleases.fetch(
      { params: { projectId: project.id } } as never,
      { user: owner },
    );
    expect(JSON.stringify(data)).toMatch(/"releasedAt":"\d{4}/);
  });

  it("deploys a stack, and follows the deploy to its end (#Q6802)", async ({
    expect,
  }) => {
    await alepha.inject(ProjectCapabilityController).setCapability.fetch(
      {
        params: { projectId: project.id, key: "ship" },
        body: { enabled: true, options: { deploy: true, stacks: true } },
      },
      { user: owner },
    );
    const rows = alepha.inject(Rows);
    const machine = await rows.machines.create({
      projectId: project.id,
      createdBy: project.createdBy,
      slug: "bay-1",
      config: { apps: { enabled: true } },
    });
    await rows.loans.create({ machineId: machine.id, projectId: project.id });
    await alepha.inject(StackController).createStack.fetch(
      {
        params: { projectId: project.id },
        body: { machineId: machine.id },
      },
      { user: owner },
    );
    await writeFile(
      join(dir, "compose.yml"),
      "services:\n  web:\n    image: nginx:1.29\n",
    );

    const deployed = run("stack deploy", ["--env", "dev"]);
    // The machine's part: no machine is connected here.
    const finished = expect
      .poll(async () => {
        const [row] = await rows.stackDeployments.findMany({});
        if (row) {
          await rows.stackDeployments.updateById(row.id, {
            status: "succeeded",
          });
        }
        return !!row;
      })
      .toBe(true);

    const [text] = await Promise.all([deployed, finished]);
    expect(text).toContain("Deployed revision 1 to");
  });

  it("is refused on another project of its owner", async ({ expect }) => {
    const refusal = async (path: string, argv: string[]) => {
      let error: any = await run(path, argv).then(
        () => undefined,
        (e: unknown) => e,
      );
      const said: string[] = [];
      for (; error; error = error.cause) said.push(String(error.message));
      return said.join("\n");
    };
    const pinned = `This run belongs to project ${project.id}`;

    expect(
      await refusal("releases check", [
        "--tag=0.1.0",
        "-p",
        String(other.slug),
      ]),
    ).toContain(pinned);
    expect(
      await refusal("artifacts push", ["--app=acme", "-p", String(other.slug)]),
    ).toContain(pinned);
  });
});
