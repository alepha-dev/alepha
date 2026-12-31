import { execFile, execFileSync } from "node:child_process";
import { promisify } from "node:util";

import {
  HostJobService,
  HostJobSpecService,
  MachineCommandTransport,
} from "@lore/core/api";
import { hostJobs, jobKeys, type Machine } from "@lore/core/schemas";
import {
  ackMachineCommand,
  createTestMachine,
  setTestRunners,
} from "@lore/core/testing/machines";
import { ApiKeyService } from "alepha/api/keys";
import { $repository } from "alepha/orm";
import { NodeHttpServerProvider } from "alepha/server";
import { afterEach, describe, it } from "vitest";

import {
  CiOrchestratorService,
  CiPipelineService,
  GitAccessService,
  LoreGitTokenService,
} from "../src/api/index.ts";
import { ciDispatched } from "../src/testing/index.ts";
import { bootCodeRepo, type CodeRepoContext } from "./fixtures/codeRepo.ts";

class RecordingTransport extends MachineCommandTransport {
  override async push(
    _machine: Machine,
    _frame: Parameters<MachineCommandTransport["push"]>[1],
  ): Promise<boolean> {
    return true;
  }
}

class Probe {
  public readonly hostJobs = $repository(hostJobs);
  public readonly keys = $repository(jobKeys);
}

type World = CodeRepoContext & { probe: Probe };

const ORIGIN = "http://localhost:3000";

/**
 * What a CI job holds to reach Lore (#Q5852): a protected run (a push to
 * the default branch, a tag, a dispatch on either) gets a run key as
 * `LORE_API_KEY` with `LORE_URL`, and a git token that may create tags and
 * nothing else; any other run gets neither. The key dies with the job.
 */
describe("CI run keys and tags-only git tokens", () => {
  let w: World | undefined;

  afterEach(async () => {
    await w?.stop();
    w = undefined;
  });

  const boot = async (): Promise<World> => {
    const ctx = await bootCodeRepo({
      probes: [Probe],
      providers: [
        { provide: MachineCommandTransport, use: RecordingTransport },
      ],
    });
    const machine = await createTestMachine(ctx.alepha, {
      projectId: ctx.projectId,
      slug: "runner",
    });
    await setTestRunners(ctx.alepha, machine.id, {
      lanes: { write: 4, read: 1, chat: 1 },
    });
    await ctx.alepha.inject(CiPipelineService).create(
      ctx.projectId,
      {
        slug: "release",
        name: "Release",
        triggers: { push: { branches: ["**"] } },
        jobs: { build: { steps: [{ name: "Build", run: "echo build" }] } },
      },
      ctx.owner,
    );
    return { ...ctx, probe: ctx.alepha.inject(Probe) };
  };

  /**
   * Pushes `ref` at `sha`, and answers the CI job its run dispatched, its
   * host job row and the spec its machine pulls.
   */
  const pushRun = async (world: World, ref: string, sha: string) => {
    const orchestrator = world.alepha.inject(CiOrchestratorService);
    await orchestrator.onPush(
      world.repository,
      [{ ref, oldId: "0".repeat(40), newId: sha }],
      world.owner,
    );
    await ciDispatched(world.alepha);
    const run = (await orchestrator.listRuns(world.projectId, {})).find(
      (it) => it.ref === ref.replace(/^refs\/heads\//, ""),
    );
    if (!run) throw new Error(`No run for ${ref}`);
    const job = (await orchestrator.getRun(world.projectId, run.id)).jobs[0]!;
    const row = await world.alepha
      .inject(HostJobService)
      .getRow(job.hostJobId!);
    const spec = (await world.alepha
      .inject(HostJobSpecService)
      .spec(row, ORIGIN)) as {
      env: Record<string, string>;
      secrets?: Record<string, string>;
      github: { token: string };
    };
    return { row, spec };
  };

  const ack = async (
    world: World,
    hostJobId: string,
    status: "running" | "done",
  ) => {
    const row = await world.probe.hostJobs.getById(hostJobId);
    if (status === "done") {
      await ackMachineCommand(world.alepha, row.machineId!, {
        id: row.commandId!,
        status: "running",
      });
    }
    await ackMachineCommand(world.alepha, row.machineId!, {
      id: row.commandId!,
      status,
    });
  };

  it("gives a protected run LORE_URL and a run key, revoked when its job ends", async ({
    expect,
  }) => {
    w = await boot();
    const sha = w.history.commit("init", { "README.md": "v1\n" });
    w.history.push();
    const { row, spec } = await pushRun(w, "refs/heads/main", sha);

    expect(spec.env).toMatchObject({
      LORE_URL: ORIGIN,
      LORE_CI_JOB: "build",
      // The old name, kept one release.
      LORE_JOB_KEY: "build",
    });
    // A secret, so Bay scrubs it from the log like any other.
    expect(spec.env).not.toHaveProperty("LORE_API_KEY");
    const key = spec.secrets?.LORE_API_KEY ?? "";
    expect(key).toMatch(/^ak_lorerun_/);
    expect(spec.secrets?.LORE_GIT_TOKEN).toBe(spec.github.token);

    const payload = w.alepha
      .inject(LoreGitTokenService)
      .verify(spec.github.token);
    expect(payload).toMatchObject({ write: true, tagsOnly: true });

    const keys = w.alepha.inject(ApiKeyService);
    expect(await keys.validate(key)).not.toBeNull();
    const [pin] = await w.probe.keys.findMany({
      where: { jobId: { eq: row.id } },
    });
    expect(pin).toMatchObject({ kind: "run", projectId: w.projectId });

    await ack(w, row.id, "done");
    expect(await keys.validate(key)).toBeNull();
    const [revoked] = await w.probe.keys.findMany({
      where: { jobId: { eq: row.id } },
    });
    expect(revoked?.revokedAt).toBeTruthy();
  });

  it("gives a work branch and lore/land no key and a read-only token", async ({
    expect,
  }) => {
    w = await boot();
    const sha = w.history.commit("init", { "README.md": "v1\n" });
    w.history.push();
    for (const ref of ["refs/heads/feat/x", "refs/heads/lore/land"]) {
      const { row, spec } = await pushRun(w, ref, sha);
      expect(spec.env).not.toHaveProperty("LORE_URL");
      expect(spec.secrets ?? {}).not.toHaveProperty("LORE_API_KEY");
      expect(spec.secrets ?? {}).not.toHaveProperty("LORE_GIT_TOKEN");
      expect(spec.env.LORE_CI_JOB).toBe("build");
      const payload = w.alepha
        .inject(LoreGitTokenService)
        .verify(spec.github.token);
      expect(payload?.write).toBe(false);
      expect(payload?.tagsOnly).toBeUndefined();
      expect(
        await w.probe.keys.findMany({ where: { jobId: { eq: row.id } } }),
      ).toHaveLength(0);
    }
  });

  it("lets a protected run's git token create a tag, and nothing else, at receive-pack", async ({
    expect,
  }) => {
    w = await boot();
    const sha = w.history.commit("init", { "README.md": "v1\n" });
    w.history.push();
    const { row, spec } = await pushRun(w, "refs/heads/main", sha);
    await ack(w, row.id, "running");

    const base = new URL(w.alepha.inject(NodeHttpServerProvider).hostname);
    base.username = "x-lore-token";
    base.password = spec.github.token;
    base.pathname = `/${w.projectSlug}.git`;
    const url = base.toString();
    // Async: the server answering the push runs in this very process.
    const run = promisify(execFile);
    const git = async (...args: string[]) => {
      try {
        await run("git", args, {
          cwd: w!.history.work,
          env: {
            PATH: process.env.PATH,
            HOME: w!.history.work,
            GIT_CONFIG_NOSYSTEM: "1",
            GIT_TERMINAL_PROMPT: "0",
          },
        });
        return "";
      } catch (error) {
        return String((error as { stderr?: string }).stderr ?? error);
      }
    };

    // Reads still work: the checkout uses the same token.
    expect(await git("ls-remote", url)).toBe("");

    // A new tag is the one thing it pushes.
    w.history.git("tag", "v1.0.0");
    expect(await git("push", url, "refs/tags/v1.0.0")).toBe("");
    expect(
      execFileSync("git", ["--git-dir", w.history.remote, "tag"], {
        encoding: "utf8",
      }),
    ).toContain("v1.0.0");

    // Not a branch.
    w.history.commit("next", { "README.md": "v2\n" });
    expect(await git("push", url, "main")).toContain("pushes new tags only");
    // Not a moved tag.
    w.history.git("tag", "-f", "v1.0.0");
    expect(await git("push", "--force", url, "refs/tags/v1.0.0")).toContain(
      "exists already",
    );
    // Not a deleted one.
    expect(await git("push", url, ":refs/tags/v1.0.0")).toContain(
      "cannot delete refs/tags/v1.0.0",
    );
    expect(
      execFileSync(
        "git",
        ["--git-dir", w.history.remote, "rev-parse", "v1.0.0^{commit}"],
        { encoding: "utf8" },
      ).trim(),
    ).toBe(sha);
  });

  it("refuses a run key at git smart HTTP", async ({ expect }) => {
    w = await boot();
    const sha = w.history.commit("init", { "README.md": "v1\n" });
    w.history.push();
    const { spec } = await pushRun(w, "refs/heads/main", sha);
    const key = spec.secrets?.LORE_API_KEY ?? "";
    const decision = await w.alepha.inject(GitAccessService).authorize({
      authorization: `Basic ${btoa(`x-lore-token:${key}`)}`,
      url: new URL(`http://localhost/${w.projectSlug}.git/info/refs`),
      projectSlug: w.projectSlug,
      service: "git-upload-pack",
    });
    expect(decision).toMatchObject({ allowed: false, status: 404 });
  });
});
