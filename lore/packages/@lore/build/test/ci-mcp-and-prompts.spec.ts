import {
  HostJobService,
  JobKeyService,
  MachineCommandTransport,
} from "@lore/core/api";
import { hostJobs, type Machine } from "@lore/core/schemas";
import {
  ackMachineCommand,
  createTestMachine,
  setTestRunners,
} from "@lore/core/testing/machines";
import { ApiKeyController } from "alepha/api/keys";
import { $repository } from "alepha/orm";
import { NodeHttpServerProvider } from "alepha/server";
import { afterEach, describe, it } from "vitest";

import { CiOrchestratorService, CiPipelineService } from "../src/api/index.ts";
import { LoreJobCiRuns } from "../src/api/services/LoreJobCiRuns.ts";
import { bootCodeRepo, type CodeRepoContext } from "./fixtures/codeRepo.ts";

class RecordingTransport extends MachineCommandTransport {
  override async push(
    _machine: Machine,
    _frame: Parameters<MachineCommandTransport["push"]>[1],
  ): Promise<boolean> {
    return true;
  }
}

class McpProbe {
  public readonly hostJobs = $repository(hostJobs);
}

describe("Lore CI MCP tools & job-key guardrails (#Q5509)", () => {
  let ctx: CodeRepoContext | undefined;

  afterEach(async () => {
    await ctx?.stop();
    ctx = undefined;
  });

  async function callMcp(
    world: CodeRepoContext,
    token: string,
    name: string,
    args: Record<string, unknown>,
  ): Promise<{
    isError?: boolean;
    data?: Record<string, unknown>;
    text?: string;
  }> {
    const baseUrl = world.alepha.inject(NodeHttpServerProvider).hostname;
    const res = await fetch(`${baseUrl}/mcp`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name, arguments: args },
      }),
    });
    const json = (await res.json()) as {
      result?: { isError?: boolean; content?: Array<{ text?: string }> };
      error?: { message?: string };
    };
    const text = json.result?.content?.[0]?.text ?? json.error?.message;
    let data: Record<string, unknown> | undefined;
    if (text && !json.result?.isError) {
      try {
        data = JSON.parse(text) as Record<string, unknown>;
      } catch {
        // non-JSON text
      }
    }
    return { isError: Boolean(json.result?.isError || json.error), data, text };
  }

  it("refuses machine_default's retired ci and clear, naming what replaced them (#Q6753)", async ({
    expect,
  }) => {
    ctx = await bootCodeRepo({ mcp: true });
    const world = ctx;
    const { token } = (
      await world.alepha
        .inject(ApiKeyController)
        .createApiKey.fetch(
          { body: { name: "machine-default" } },
          { user: world.owner },
        )
    ).data;
    for (const slug of ["runner-a", "runner-b"]) {
      const machine = await createTestMachine(world.alepha, {
        projectId: world.projectId,
        slug,
      });
      await setTestRunners(world.alepha, machine.id, {});
    }
    const call = (name: string, args: Record<string, unknown> = {}) =>
      callMcp(world, token, name, { project: world.projectId, ...args });
    const marked = async () => {
      const { data } = await call("machine_list");
      const items = data!.items as Array<Record<string, unknown>>;
      expect(items.some((it) => "defaultCi" in it)).toBe(false);
      return items.filter((it) => it.newRuns === "auto").map((it) => it.slug);
    };

    // The default CI machine is retired (#Q6753): `ci` and `clear` name what
    // replaced them, and change nothing.
    for (const args of [
      { machine: "runner-b", ci: true },
      { ci: true, clear: true },
      { clear: true },
    ]) {
      const refused = await call("machine_default", args);
      expect(refused.isError).toBe(true);
      expect(refused.text).toContain("lore machine runs");
    }

    const plain = await call("machine_default", { machine: "runner-a" });
    // The default is now a machine set Auto, the others Auto set Spare.
    expect(plain.data).toMatchObject({ slug: "runner-a", newRuns: "auto" });
    expect(await marked()).toEqual(["runner-a"]);
    expect((await call("machine_default", {})).isError).toBe(true);
  });

  it("creates and updates a pipeline, schedule included, for a member who administers the code, and for no job key (#Q6646)", async ({
    expect,
  }) => {
    ctx = await bootCodeRepo({ mcp: true, probes: [McpProbe] });
    const world = ctx;
    const tokenOf = async (user: CodeRepoContext["owner"]) =>
      (
        await world.alepha
          .inject(ApiKeyController)
          .createApiKey.fetch({ body: { name: "pipelines" } }, { user })
      ).data.token;
    const call = (token: string, name: string, args: Record<string, unknown>) =>
      callMcp(world, token, name, { project: world.projectId, ...args });
    const owner = await tokenOf(world.owner);
    const jobs = { test: { steps: [{ name: "Test", run: "yarn test" }] } };
    const nightly = {
      pipeline: "nightly",
      name: "Nightly",
      triggers: { schedule: { cron: "0 3 * * *", skipUnchanged: true } },
      jobs,
    };

    const created = await call(owner, "ci_pipeline_create", nightly);
    expect(created.isError, created.text).toBe(false);
    expect(created.data).toMatchObject({
      slug: "nightly",
      enabled: true,
      triggers: nightly.triggers,
      jobs,
    });

    // Only what is sent changes.
    const updated = await call(owner, "ci_pipeline_update", {
      pipeline: "nightly",
      triggers: { schedule: { cron: "0 5 * * *" } },
    });
    expect(updated.isError, updated.text).toBe(false);
    expect(updated.data).toMatchObject({
      name: "Nightly",
      enabled: true,
      triggers: { schedule: { cron: "0 5 * * *" } },
      jobs,
    });

    // The validation of the form and the CLI.
    const never = await call(owner, "ci_pipeline_update", {
      pipeline: "nightly",
      triggers: { schedule: { cron: "99 3 * * *" } },
    });
    expect(never.isError).toBe(true);
    expect(never.text).toContain("is not a cron expression that ever runs");

    // A member may read the pipelines, not write them.
    const member = await tokenOf(await world.addMember("member"));
    // A job of the owner's.
    const machine = await createTestMachine(world.alepha, {
      projectId: world.projectId,
      slug: "runner",
    });
    await setTestRunners(world.alepha, machine.id, {});
    const job = await world.alepha.inject(HostJobService).start({
      projectId: world.projectId,
      machineId: machine.id,
      kind: "agent",
      startedBy: world.owner.id,
      input: {
        agent: "claude",
        hostLogin: true,
        source: { mode: "none" },
        prompt: "work",
        timeoutSeconds: 600,
      },
    });
    await ackMachineCommand(world.alepha, machine.id, {
      id: (await world.alepha.inject(McpProbe).hostJobs.getById(job.id))
        .commandId!,
      status: "running",
    });
    const jobToken = await world.alepha.inject(JobKeyService).mint(job, {});
    expect(
      (await call(jobToken, "ci_pipeline_list", {})).isError,
      "the job key works",
    ).toBe(false);
    for (const token of [member, jobToken]) {
      const refusals = [
        await call(token, "ci_pipeline_create", {
          ...nightly,
          pipeline: "other",
        }),
        await call(token, "ci_pipeline_update", {
          pipeline: "nightly",
          enabled: false,
        }),
      ];
      expect(refusals.map((it) => it.isError)).toEqual([true, true]);
      if (token === jobToken) {
        for (const refusal of refusals) {
          expect(refusal.text).toContain("job key");
        }
      }
    }
    const list = await call(owner, "ci_pipeline_list", {});
    expect(list.data!.pipelines).toMatchObject([
      { slug: "nightly", enabled: true },
    ]);
  });

  it("enforces ci_run job-key-only contract and refuses autonomous job keys on ci_dispatch/cancel/rerun", async ({
    expect,
  }) => {
    ctx = await bootCodeRepo({
      mcp: true,
      probes: [McpProbe],
      providers: [
        { provide: MachineCommandTransport, use: RecordingTransport },
      ],
    });

    const pipelines = ctx.alepha.inject(CiPipelineService);
    const hostJobsSvc = ctx.alepha.inject(HostJobService);
    const jobKeys = ctx.alepha.inject(JobKeyService);
    const orchestrator = ctx.alepha.inject(CiOrchestratorService);
    const probe = ctx.alepha.inject(McpProbe);

    const m1 = await createTestMachine(ctx.alepha, {
      projectId: ctx.projectId,
      slug: "runner-mcp",
    });
    await setTestRunners(ctx.alepha, m1.id, {
      lanes: { write: 1, read: 1, chat: 1 },
    });

    ctx.history.commit("init", { "README.md": "v1\n" });
    ctx.history.checkout("-b", "feat/mcp");
    const headSha = ctx.history.commit("feat", {
      "src/index.ts": "export {};\n",
    });
    ctx.history.push();

    await pipelines.create(
      ctx.projectId,
      {
        slug: "verify",
        name: "Verify",
        triggers: {
          pull_request: {},
          dispatch: {},
        },
        jobs: {
          test: {
            name: "Test",
            steps: [{ name: "Run", run: "echo ok" }],
          },
        },
      },
      ctx.owner,
    );

    // Start a running write-lane agent job and mint its ak_lorejob_* key.
    const parent = await hostJobsSvc.start({
      projectId: ctx.projectId,
      machineId: m1.id,
      kind: "agent",
      startedBy: ctx.owner.id,
      input: {
        agent: "claude",
        hostLogin: true,
        workspace: "mcp-test",
        source: { mode: "write", branch: "feat/mcp" },
        prompt: "work",
        timeoutSeconds: 600,
      },
    });
    const parentRow = await probe.hostJobs.getById(parent.id);
    await ackMachineCommand(ctx.alepha, parentRow.machineId!, {
      id: parentRow.commandId!,
      status: "running",
    });
    const jobToken = await jobKeys.mint(parent, {});

    // 1. Job key can list pipelines and spawn a child run via ci_run.
    const listRes = await callMcp(ctx, jobToken, "ci_pipeline_list", {
      project: ctx.projectId,
    });
    expect(listRes.isError).toBe(false);
    expect(
      (listRes.data?.pipelines as Array<{ slug: string }>)?.[0]?.slug,
    ).toBe("verify");

    const runRes = await callMcp(ctx, jobToken, "ci_run", {
      project: ctx.projectId,
      pipeline: "verify",
      ref: "feat/mcp",
      sha: headSha,
      waitSeconds: 0,
    });
    expect(runRes.isError).toBe(false);
    const run = runRes.data?.run as {
      id: string;
      parentJobId: string;
      jobs: Array<{ id: string; hostJobId: string }>;
    };
    expect(run.parentJobId).toBe(parent.id);
    expect(run.jobs[0]?.hostJobId).toBeTruthy();

    // 2. Job key can read ci_run_list, ci_run_get, and ci_job_logs.
    const runsRes = await callMcp(ctx, jobToken, "ci_run_list", {
      project: ctx.projectId,
    });
    expect(runsRes.isError).toBe(false);
    expect((runsRes.data?.runs as unknown[] | undefined)?.length).toBe(1);

    const getRes = await callMcp(ctx, jobToken, "ci_run_get", {
      project: ctx.projectId,
      run: run.id,
    });
    expect(getRes.isError).toBe(false);

    const logsRes = await callMcp(ctx, jobToken, "ci_job_logs", {
      project: ctx.projectId,
      job: run.jobs[0]!.id,
      tail: 20,
    });
    expect(logsRes.isError).toBe(false);

    // 3. Autonomous job key is REFUSED on ci_dispatch, ci_cancel, and ci_rerun.
    const dispatchRes = await callMcp(ctx, jobToken, "ci_dispatch", {
      project: ctx.projectId,
      pipeline: "verify",
      ref: "main",
    });
    expect(dispatchRes.isError).toBe(true);

    const cancelRes = await callMcp(ctx, jobToken, "ci_cancel", {
      project: ctx.projectId,
      run: run.id,
    });
    expect(cancelRes.isError).toBe(true);

    const rerunRes = await callMcp(ctx, jobToken, "ci_rerun", {
      project: ctx.projectId,
      run: run.id,
      failed: true,
    });
    expect(rerunRes.isError).toBe(true);

    // Owner dispatch still succeeds directly.
    const ownerRun = await orchestrator.dispatch(
      ctx.projectId,
      "verify",
      { ref: "main" },
      ctx.owner,
    );
    expect(ownerRun.event).toBe("dispatch");
  });

  it("lets a prompt's run dispatch the pipeline its prompt names, its args filling the inputs, and nothing else (#Q6102)", async ({
    expect,
  }) => {
    ctx = await bootCodeRepo({
      mcp: true,
      probes: [McpProbe],
      providers: [
        { provide: MachineCommandTransport, use: RecordingTransport },
      ],
    });
    const world = ctx;
    const pipelines = world.alepha.inject(CiPipelineService);
    const hostJobsSvc = world.alepha.inject(HostJobService);
    const jobKeys = world.alepha.inject(JobKeyService);
    const machine = await createTestMachine(world.alepha, {
      projectId: world.projectId,
      slug: "runner-prompt",
    });
    await setTestRunners(world.alepha, machine.id, {
      lanes: { write: 1, read: 2, chat: 1 },
    });
    world.history.commit("init", { "README.md": "v1\n" });
    world.history.push();
    const jobs = {
      ship: { name: "Ship", steps: [{ name: "Run", run: "echo ok" }] },
    };
    for (const slug of ["release", "blind"]) {
      await pipelines.create(
        world.projectId,
        {
          slug,
          name: slug,
          triggers: {
            dispatch:
              slug === "release"
                ? {
                    inputs: {
                      mode: {
                        type: "choice",
                        options: ["dry-run", "real"],
                        default: "real",
                      },
                      note: { type: "string" },
                    },
                  }
                : {},
          },
          jobs,
        } as never,
        world.owner,
      );
    }
    const keyFor = async (slug: string, mode: string) => {
      const pipeline = {
        slug,
        inputs: { mode, release: "0.2.0" },
        unconfirmed: mode === "real" ? [] : ["mode"],
      };
      const key = {
        pipeline,
        ...(mode === "real" ? {} : { rehearsal: true }),
      };
      const job = await hostJobsSvc.start({
        projectId: world.projectId,
        machineId: machine.id,
        kind: "agent",
        startedBy: world.owner.id,
        input: {
          agent: "claude",
          hostLogin: true,
          workspace: `prompt-${slug}-${mode}`,
          source: { mode: "read" },
          prompt: "release",
          timeoutSeconds: 600,
          key,
        },
      });
      return await jobKeys.mint(job, key);
    };
    const dispatch = (token: string, args: Record<string, unknown>) =>
      callMcp(world, token, "ci_dispatch", {
        project: world.projectId,
        ...args,
      });
    const inputsOf = (res: Awaited<ReturnType<typeof callMcp>>) =>
      ((res.data?.run ?? res.data) as { inputs?: unknown }).inputs;

    const dry = await keyFor("release", "dry-run");
    // The pipeline's own default is `real`: the run's arg wins over it.
    const started = await dispatch(dry, {
      pipeline: "release",
      inputs: { note: "hello" },
    });
    expect(started.text).not.toContain("cannot");
    expect(started.isError).toBe(false);
    expect(inputsOf(started)).toMatchObject({ mode: "dry-run", note: "hello" });
    // The job that asked for it shows it.
    const [shown] = await world.alepha
      .inject(LoreJobCiRuns)
      .list(world.projectId, {});
    expect(shown).toMatchObject({
      name: "release",
      inputs: ["dry-run", "hello"],
    });
    expect(
      (await world.alepha.inject(McpProbe).hostJobs.getById(shown!.jobId)).input
        .workspace,
    ).toBe("prompt-release-dry-run");

    const lied = await dispatch(dry, {
      pipeline: "release",
      inputs: { mode: "real" },
    });
    expect(lied.isError).toBe(true);
    expect(lied.text).toContain('"mode" is this run\'s own');

    const other = await dispatch(dry, { pipeline: "blind" });
    expect(other.text).toContain('the pipeline "release" only');

    const branch = await dispatch(dry, { pipeline: "release", ref: "feat/x" });
    expect(branch.isError).toBe(true);
    expect(branch.text).toContain("only");

    // A pipeline with no `mode` input cannot be told it is a dry run.
    const blind = await dispatch(await keyFor("blind", "dry-run"), {
      pipeline: "blind",
    });
    expect(blind.isError).toBe(true);
    expect(blind.text).toContain('has no "mode" input');

    const real = await dispatch(await keyFor("release", "real"), {
      pipeline: "release",
    });
    expect(real.isError).toBe(false);
    expect(inputsOf(real)).toMatchObject({ mode: "real" });
  });
});
