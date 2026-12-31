import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

import {
  CiOrchestratorService,
  CiPipelineService,
  CodeCommitStatusService,
  GitRepositoryService,
} from "@lore/build/api";
import { ciDispatched } from "@lore/build/testing";
import {
  HostJobService,
  HostJobSpecService,
  MachineCommandTransport,
  ProjectController,
} from "@lore/core/api";
import { hostJobs, type Machine, projects } from "@lore/core/schemas";
import {
  ackMachineCommand,
  createTestMachine,
  setTestRunners,
} from "@lore/core/testing/machines";
import { ReleaseController } from "@lore/plan/api";
import { AppController, AppFollowService } from "@lore/ship/api";
import { packedArtifact } from "@lore/ship/testing/tarball";
import { Alepha, z } from "alepha";
import { ApiKeyController } from "alepha/api/keys";
import { AdminUserController, AlephaApiUsers } from "alepha/api/users";
import { AlephaEmail } from "alepha/email";
import { AlephaMcp } from "alepha/mcp";
import { $repository, AlephaOrm } from "alepha/orm";
import { AlephaSecurity } from "alepha/security";
import { AlephaServer, NodeHttpServerProvider } from "alepha/server";
import { AlephaFake, FakeProvider } from "alepha/testing/faker";
import { afterEach, beforeEach, describe, it } from "vitest";

import { StackRows } from "../../../packages/@lore/ship/test/support/stackWorld.ts";
import { bootLore } from "./fixtures/bootLore.ts";

const execFileAsync = promisify(execFile);

const git = (cwd: string, ...args: string[]) =>
  execFileAsync("git", args, {
    cwd,
    env: {
      ...process.env,
      GIT_TERMINAL_PROMPT: "0",
      GIT_AUTHOR_NAME: "Flow Tester",
      GIT_AUTHOR_EMAIL: "flow@example.app",
      GIT_COMMITTER_NAME: "Flow Tester",
      GIT_COMMITTER_EMAIL: "flow@example.app",
    },
  });

class RecordingTransport extends MachineCommandTransport {
  override async push(
    _machine: Machine,
    _frame: Parameters<MachineCommandTransport["push"]>[1],
  ): Promise<boolean> {
    return true;
  }
}

class FlowRows {
  public readonly projects = $repository(projects);
  public readonly hostJobs = $repository(hostJobs);
}

/**
 * A project on Lore, end to end (#Q5856, epic #E248): a fresh project with
 * Build on, a machine and a `lore.json`, no `repo connect` and no CI
 * secret, runs Verify, the landing fast-forward, Assemble, Deploy and
 * Release. The machine is played by acknowledging its commands; everything
 * else is the real server, over HTTP and git.
 */
describe("a project on Lore, end to end (#Q5856)", () => {
  let alepha: Alepha;
  let dir: string;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "lore-flow-"));
    alepha = Alepha.create({
      env: {
        LOG_LEVEL: "error",
        SERVER_PORT: 0,
        DATABASE_URL: ":memory:",
        DATA_DIR: join(dir, "data"),
        APP_SECRET: "a-strong-and-unique-app-secret-for-tests",
      },
    });
    alepha.with(AlephaOrm);
    alepha.with(AlephaServer);
    alepha.with(AlephaSecurity);
    alepha.with(AlephaEmail);
    alepha.with(AlephaApiUsers);
    alepha.with(AlephaFake);
    alepha.with(AlephaMcp);
    alepha.with({ provide: MachineCommandTransport, use: RecordingTransport });
    bootLore(alepha, ["api", "mcp"]);
    alepha.inject(FlowRows);
    alepha.inject(StackRows);
    await alepha.start();
  });

  afterEach(async () => {
    await alepha.stop();
    await rm(dir, { recursive: true, force: true });
  });

  const waitFor = async <T>(read: () => Promise<T | undefined>): Promise<T> => {
    for (let i = 0; i < 200; i++) {
      const value = await read();
      if (value !== undefined) return value;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    throw new Error("timed out");
  };

  it("verifies, lands, assembles, deploys and releases with no manual wiring", async ({
    expect,
  }) => {
    const base = alepha.inject(NodeHttpServerProvider).hostname;
    const rows = alepha.inject(FlowRows);
    const stack = alepha.inject(StackRows);
    const orchestrator = alepha.inject(CiOrchestratorService);
    const specs = alepha.inject(HostJobSpecService);
    const hostJobService = alepha.inject(HostJobService);

    // The owner, with an API key for git from a laptop.
    const fake = alepha
      .inject(FakeProvider)
      .generate(z.object({ username: z.string(), email: z.email() }));
    const created = await alepha
      .inject(AdminUserController)
      .createUser.fetch(
        { body: { ...fake, roles: ["user"] } },
        { user: { id: crypto.randomUUID(), roles: ["admin"] } },
      );
    const owner = { id: created.data.id, roles: created.data.roles };
    const ownerKey = (
      await alepha
        .inject(ApiKeyController)
        .createApiKey.fetch({ body: { name: "laptop" } }, { user: owner })
    ).data.token;

    // A fresh project with Build on: no repo connect anywhere.
    const project = (
      await alepha.inject(ProjectController).createProject.fetch(
        {
          body: {
            title: "Flow",
            capabilities: [
              { key: "plan", options: { epics: true } },
              { key: "build" },
              { key: "prompts" },
              { key: "ship", options: { deploy: true } },
            ],
          },
        },
        { user: owner },
      )
    ).data;
    expect((await rows.projects.findById(project.id))?.repositoryProvider).toBe(
      "lore",
    );
    const repo = await alepha
      .inject(GitRepositoryService)
      .requireByProject(project.id);

    // A machine, lent to the project for CI, jobs and apps.
    const machine = await createTestMachine(alepha, {
      projectId: project.id,
      slug: "box",
    });
    await setTestRunners(alepha, machine.id, {
      lanes: { write: 4, read: 2, chat: 1 },
    });
    await stack.machines.updateById(machine.id, {
      version: "1.5.0",
      config: { ...machine.config, apps: { enabled: true } },
    } as never);

    // lore.json, pushed from a laptop.
    const local = join(dir, "work");
    await git(dir, "init", "-b", "main", local);
    await writeFile(
      join(local, "lore.json"),
      JSON.stringify({
        project: project.slug,
        setup: "yarn install --immutable",
        verify: "yarn alepha verify",
        cache: ["node_modules"],
      }),
    );
    await git(local, "add", "lore.json");
    await git(local, "commit", "-m", "init");
    const remote = new URL(`${base}/${project.slug}.git`);
    remote.username = "lore";
    remote.password = ownerKey;
    await git(local, "remote", "add", "origin", remote.toString());
    await git(local, "push", "origin", "main");

    // Assemble on every push to main, Release on dispatch.
    const pipelines = alepha.inject(CiPipelineService);
    await pipelines.create(
      project.id,
      {
        slug: "assemble",
        name: "Assemble",
        triggers: { push: { branches: ["main"] } },
        jobs: {
          build: {
            steps: [
              { name: "Push", run: "yarn lore artifacts push --tag latest" },
            ],
          },
        },
      },
      owner,
    );
    await pipelines.create(
      project.id,
      {
        slug: "release",
        name: "Release",
        triggers: {
          dispatch: {
            inputs: {
              bump: {
                type: "choice",
                options: ["patch", "minor", "major"],
                default: "patch",
                required: true,
              },
              dry_run: { type: "boolean", default: false },
            },
          },
        },
        jobs: {
          release: {
            steps: [{ name: "Publish", run: "yarn lore releases publish" }],
          },
        },
      },
      owner,
    );

    // 1. A write job's spec carries setup, run before the agent starts.
    const work = await hostJobService.start({
      projectId: project.id,
      machineId: machine.id,
      kind: "agent",
      startedBy: owner.id,
      input: {
        agent: "claude",
        hostLogin: true,
        workspace: "q1",
        source: { mode: "write", branch: "q/1" },
        prompt: "work quest 1",
        timeoutSeconds: 600,
      },
    });
    const workSpec = (await specs.spec(
      await hostJobService.getRow(work.id),
      base,
    )) as { source?: { setup?: string } };
    expect(workSpec.source?.setup).toBe("yarn install --immutable");

    // 2. The work lands: Verify runs on lore/land, and main moves only once
    // it is green.
    await git(local, "checkout", "-b", "q/1");
    await writeFile(join(local, "app.ts"), "export const app = 1;\n");
    await git(local, "add", "app.ts");
    await git(local, "commit", "-m", "feat: app (#Q1)");
    const landed = (await git(local, "rev-parse", "HEAD")).stdout.trim();
    await git(local, "push", "origin", "q/1:lore/land");
    const verifyRun = await waitFor(async () =>
      (await orchestrator.listRuns(project.id, {})).find(
        (run) => run.pipelineSlug === "verify" && run.sha === landed,
      ),
    );
    await ciDispatched(alepha);
    const verifyJob = (await orchestrator.getRun(project.id, verifyRun.id))
      .jobs[0]!;
    expect(verifyJob.hostJobId).toBeTruthy();
    const verifySpec = (await specs.spec(
      await hostJobService.getRow(verifyJob.hostJobId!),
      base,
    )) as {
      steps: Array<{ run: string }>;
      cachePaths?: string[];
      secrets?: Record<string, string>;
    };
    expect(verifySpec.steps.map((step) => step.run)).toEqual([
      "yarn install --immutable",
      "yarn alepha verify",
    ]);
    expect(verifySpec.cachePaths).toEqual(["node_modules"]);
    // lore/land is not a protected run: no key.
    expect(verifySpec.secrets ?? {}).not.toHaveProperty("LORE_API_KEY");

    // While it runs, a push of main is refused.
    await expect(git(local, "push", "origin", "q/1:main")).rejects.toThrow(
      /no passing "verify" status/,
    );
    const finish = async (hostJobId: string, status: "done" | "failed") => {
      const row = await rows.hostJobs.getById(hostJobId);
      await ackMachineCommand(alepha, row.machineId!, {
        id: row.commandId!,
        status: "running",
      });
      await ackMachineCommand(alepha, row.machineId!, {
        id: row.commandId!,
        status,
      });
    };
    // Red: main stays where it was.
    await finish(verifyJob.hostJobId!, "failed");
    const red = await alepha
      .inject(CodeCommitStatusService)
      .listStatuses(repo, landed);
    expect(red.find((it) => it.context === "verify")?.state).toBe("failing");
    await expect(git(local, "push", "origin", "q/1:main")).rejects.toThrow(
      /no passing "verify" status/,
    );
    // Green after a rerun: the fast-forward passes.
    const rerun = await orchestrator.rerun(project.id, verifyRun.id, {}, owner);
    await finish(rerun.jobs[0]!.hostJobId!, "done");
    await git(local, "push", "origin", "q/1:main");

    // 3. The push of main runs Assemble, whose job holds a run key: the
    // artifact push needs nothing else.
    const assemble = await waitFor(async () =>
      (await orchestrator.listRuns(project.id, {})).find(
        (run) => run.pipelineSlug === "assemble" && run.sha === landed,
      ),
    );
    await ciDispatched(alepha);
    const assembleJob = (await orchestrator.getRun(project.id, assemble.id))
      .jobs[0]!;
    const assembleRow = await hostJobService.getRow(assembleJob.hostJobId!);
    await ackMachineCommand(alepha, assembleRow.machineId!, {
      id: assembleRow.commandId!,
      status: "running",
    });
    const assembleSpec = (await specs.spec(assembleRow, base)) as {
      env: Record<string, string>;
      secrets?: Record<string, string>;
    };
    const runKey = assembleSpec.secrets?.LORE_API_KEY ?? "";
    expect(runKey).toMatch(/^ak_lorerun_/);
    expect(assembleSpec.env.LORE_URL).toBe(base);

    // 4. A copy following latest deploys the pushed build.
    const instance = (
      await alepha.inject(AppController).createApp.fetch(
        {
          params: { projectId: project.id },
          body: { app: "flow", env: "staging" },
        },
        { user: owner },
      )
    ).data;
    await alepha.inject(AppController).updateApp.fetch(
      {
        params: { projectId: project.id, app: "flow", env: "staging" },
        body: { machineId: machine.id, followTag: "latest" },
      },
      { user: owner },
    );
    const form = new FormData();
    form.set("app", "flow");
    form.set("tag", "latest");
    form.set("commitSha", landed);
    form.set(
      "file",
      await packedArtifact({ manifest: { runtimes: [{ runtime: "node" }] } }),
    );
    const pushed = await fetch(`${base}/api/projects/${project.id}/artifacts`, {
      method: "POST",
      headers: { authorization: `Bearer ${runKey}` },
      body: form,
    });
    expect(pushed.status).toBe(200);
    await alepha.inject(AppFollowService).runDue();
    const deploys = await stack.deployments.findMany({
      where: { instanceId: { eq: instance.id } },
    });
    expect(deploys).toHaveLength(1);
    expect(deploys[0]).toMatchObject({ tag: "latest" });
    await finish(assembleRow.id, "done");

    // 5. A dispatched Release pushes its tag with the tags-only token,
    // never main, and publishes the Lore release with its run key.
    const release = (
      await alepha
        .inject(ReleaseController)
        .createRelease.fetch(
          { params: { projectId: project.id }, body: { tag: "1.0.0" } },
          { user: owner },
        )
    ).data;
    const dispatched = await orchestrator.dispatch(
      project.id,
      "release",
      { inputs: { bump: "minor" } },
      owner,
    );
    const releaseRow = await hostJobService.getRow(
      dispatched.jobs[0]!.hostJobId!,
    );
    await ackMachineCommand(alepha, releaseRow.machineId!, {
      id: releaseRow.commandId!,
      status: "running",
    });
    const releaseSpec = (await specs.spec(releaseRow, base)) as {
      env: Record<string, string>;
      secrets?: Record<string, string>;
    };
    expect(releaseSpec.env).toMatchObject({
      LORE_INPUT_BUMP: "minor",
      LORE_INPUT_DRY_RUN: "false",
    });
    const tagRemote = new URL(`${base}/${project.slug}.git`);
    tagRemote.username = "x-lore-token";
    tagRemote.password = releaseSpec.secrets?.LORE_GIT_TOKEN ?? "";
    await git(local, "tag", "1.0.0");
    await git(local, "push", tagRemote.toString(), "1.0.0");
    await writeFile(join(local, "release.txt"), "1.0.0\n");
    await git(local, "add", "release.txt");
    await git(local, "commit", "-m", "release: 1.0.0");
    await expect(
      git(local, "push", tagRemote.toString(), "HEAD:main"),
    ).rejects.toThrow();
    const published = await fetch(`${base}/api/publishRelease/${release.id}`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${releaseSpec.secrets?.LORE_API_KEY}`,
        "content-type": "application/json",
      },
      body: "{}",
    });
    expect(published.status).toBe(200);
  });
});
