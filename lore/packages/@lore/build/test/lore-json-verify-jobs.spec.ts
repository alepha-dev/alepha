import { HostJobService, MachineCommandTransport } from "@lore/core/api";
import { hostJobs, type Machine } from "@lore/core/schemas";
import {
  ackMachineCommand,
  createTestMachine,
  setTestRunners,
} from "@lore/core/testing/machines";
import { $repository } from "alepha/orm";
import { afterEach, describe, it } from "vitest";

import {
  CiOrchestratorService,
  CodeCommitStatusService,
  DefaultBranchVerifyGuard,
  LoreJsonService,
} from "../src/api/index.ts";
import { ciDispatched } from "../src/testing/index.ts";
import { bootCodeRepo, type CodeRepoContext } from "./fixtures/codeRepo.ts";

class SilentTransport extends MachineCommandTransport {
  override async push(_machine: Machine): Promise<boolean> {
    return true;
  }
}

class HostJobProbe {
  public readonly hostJobs = $repository(hostJobs);
}

/**
 * Runs `beforeNext` once, between what a job read and what it writes.
 */
class PausedStatuses extends CodeCommitStatusService {
  public beforeNext?: () => Promise<void>;

  override async setStatuses(
    ...args: Parameters<CodeCommitStatusService["setStatuses"]>
  ) {
    const before = this.beforeNext;
    this.beforeNext = undefined;
    await before?.();
    return await super.setStatuses(...args);
  }
}

const ZERO = "0".repeat(40);

/**
 * `lore.json`'s `verify` as named jobs (#Q6588): the built-in check runs
 * them in parallel, and its one `verify` status speaks for all of them.
 */
describe("lore.json verify jobs (#Q6588)", () => {
  describe("LoreJsonService.parse", () => {
    const parse = (verify: unknown) =>
      LoreJsonService.parse(JSON.stringify({ verify }));

    it("reads a job as a command or as run, needs and timeoutMinutes", ({
      expect,
    }) => {
      expect(
        parse({
          checks: " yarn lint ",
          test: { run: "yarn test", timeoutMinutes: 60 },
          e2e: { run: "yarn e2e", needs: ["checks"] },
        }).verify,
      ).toEqual({
        checks: { run: "yarn lint" },
        test: { run: "yarn test", timeoutMinutes: 60 },
        e2e: { run: "yarn e2e", needs: ["checks"] },
      });
    });

    it("keeps a string and false as they were", ({ expect }) => {
      expect(parse("yarn v").verify).toBe("yarn v");
      expect(parse(false).verify).toBe(false);
      expect(parse(42).verify).toBeUndefined();
    });

    it("turns invalid jobs into a check that fails, saying why", ({
      expect,
    }) => {
      const cases: Array<[unknown, RegExp]> = [
        [{}, /has no job/],
        [{ "bad name": "x" }, /"bad name"/],
        [{ test: { timeoutMinutes: 5 } }, /"test".*run/],
        [{ test: "" }, /"test".*run/],
        [{ test: { run: "x", timeoutMinutes: 0 } }, /"test".*timeoutMinutes/],
        [{ test: { run: "x", timeoutMinutes: 721 } }, /"test".*timeoutMinutes/],
        [{ test: { run: "x", needs: "lint" } }, /"test".*needs/],
        [{ test: { run: "x", needs: ["lint"] } }, /"test".*"lint"/],
        [
          { a: { run: "x", needs: ["b"] }, b: { run: "x", needs: ["a"] } },
          /"a", "b".*each other/,
        ],
        [
          Object.fromEntries(
            Array.from({ length: 21 }, (_, i) => [`job${i}`, "x"]),
          ),
          /at most 20/,
        ],
      ];
      for (const [verify, reason] of cases) {
        const command = parse(verify).verify;
        expect(command).toMatch(/^echo 'lore\.json: .*' >&2; exit 1$/);
        expect(command).toMatch(reason);
      }
    });

    it("quotes a job's name in the failing command", ({ expect }) => {
      expect(parse({ "a'; true; '": "x" }).verify).toContain(
        `"a'\\''; true; '\\''"`,
      );
    });
  });

  describe("the built-in check", () => {
    let ctx: CodeRepoContext | undefined;

    afterEach(async () => {
      await ctx?.stop();
      ctx = undefined;
    });

    const boot = async (verify: unknown, write = 3) => {
      ctx = await bootCodeRepo({
        probes: [HostJobProbe],
        providers: [
          { provide: MachineCommandTransport, use: SilentTransport },
          { provide: CodeCommitStatusService, use: PausedStatuses },
        ],
      });
      const world = ctx;
      const machine = await createTestMachine(world.alepha, {
        projectId: world.projectId,
        slug: "runner",
      });
      await setTestRunners(world.alepha, machine.id, {
        lanes: { write, read: 1, chat: 1 },
      });
      world.history.commit("init", {
        "lore.json": JSON.stringify({
          setup: "yarn install --immutable",
          verify,
          cache: [".yarn/cache"],
        }),
      });
      world.history.push();
      const orchestrator = world.alepha.inject(CiOrchestratorService);
      const probe = world.alepha.inject(HostJobProbe);

      const land = async () => {
        world.history.checkout("-b", "lore/land");
        const sha = world.history.commit("feat", { "app.ts": "export {};\n" });
        world.history.push();
        const [run] = await orchestrator.onPush(world.repository, [
          { ref: "refs/heads/lore/land", oldId: ZERO, newId: sha },
        ]);
        await ciDispatched(world.alepha);
        return { sha, runId: run!.id };
      };
      const jobs = async (runId: string) =>
        new Map(
          (await orchestrator.getRun(world.projectId, runId)).jobs.map(
            (job) => [job.jobKey, job],
          ),
        );
      const finish = async (
        runId: string,
        key: string,
        status: "done" | "failed",
      ) => {
        const job = (await jobs(runId)).get(key)!;
        const row = await probe.hostJobs.getById(job.hostJobId!);
        for (const step of ["running", status] as const) {
          await ackMachineCommand(world.alepha, row.machineId!, {
            id: row.commandId!,
            status: step,
          });
        }
      };
      const verifyStatus = async (sha: string) => {
        const all = await world.alepha
          .inject(CodeCommitStatusService)
          .listStatuses(world.repository, sha);
        // One status for the whole check, whatever the number of jobs.
        if (all.length !== 1 || all[0]!.context !== "verify") {
          throw new Error(`Unexpected statuses: ${JSON.stringify(all)}`);
        }
        return all[0]!;
      };
      const verified = (sha: string) =>
        world.alepha
          .inject(DefaultBranchVerifyGuard)
          .verified(world.repository, sha);
      return {
        world,
        machine,
        orchestrator,
        land,
        jobs,
        finish,
        verifyStatus,
        verified,
      };
    };

    const THREE = {
      checks: "yarn lint",
      test: { run: "yarn test", timeoutMinutes: 60 },
      e2e: { run: "yarn e2e", needs: ["checks"], timeoutMinutes: 40 },
    };

    it("gives each job its setup, cache, needs and time limit, and one command to the prompts", async ({
      expect,
    }) => {
      const { world, land, orchestrator, jobs } = await boot(THREE);
      const { runId } = await land();
      const config = await world.alepha
        .inject(LoreJsonService)
        .forProject(world.projectId);
      expect(config.verify).toBe("yarn lint && yarn test && yarn e2e");
      // checks (30, the default) then e2e (40), longer than test (60).
      expect(config.verifyMinutes).toBe(70);

      const setup = { name: "setup", run: "yarn install --immutable" };
      expect(CiOrchestratorService.builtinVerify(config)?.jobs).toEqual({
        checks: {
          name: "checks",
          steps: [setup, { name: "checks", run: "yarn lint" }],
          cache: [".yarn/cache"],
          timeoutMinutes: 30,
        },
        test: {
          name: "test",
          steps: [setup, { name: "test", run: "yarn test" }],
          cache: [".yarn/cache"],
          timeoutMinutes: 60,
        },
        e2e: {
          name: "e2e",
          needs: ["checks"],
          steps: [setup, { name: "e2e", run: "yarn e2e" }],
          cache: [".yarn/cache"],
          timeoutMinutes: 40,
        },
      });

      // Side by side on one machine; e2e waits for what it needs.
      const run = await orchestrator.getRun(world.projectId, runId);
      expect(run.pipelineName).toBe(CiOrchestratorService.VERIFY_NAME);
      const byKey = await jobs(runId);
      expect(byKey.get("checks")!.status).toBe("running");
      expect(byKey.get("test")!.status).toBe("running");
      expect(byKey.get("e2e")!.status).toBe("queued");
    });

    it("groups a command that would not chain as it is", async ({ expect }) => {
      const { world } = await boot({ a: "x || y", b: "z" });
      const config = await world.alepha
        .inject(LoreJsonService)
        .forProject(world.projectId);
      expect(config.verify).toBe("(x || y) && z");
    });

    it("passes verify only once every job passed", async ({ expect }) => {
      const { land, finish, verifyStatus, verified } = await boot(THREE);
      const { sha, runId } = await land();
      expect((await verifyStatus(sha)).state).toBe("pending");
      await finish(runId, "checks", "done");
      await finish(runId, "test", "done");
      expect(await verifyStatus(sha)).toMatchObject({
        state: "pending",
        description: "2 of 3 jobs passed",
      });
      expect(await verified(sha)).toBe(false);
      await finish(runId, "e2e", "done");
      expect(await verifyStatus(sha)).toMatchObject({
        state: "passing",
        description: "3 of 3 jobs passed",
      });
      expect(await verified(sha)).toBe(true);
    });

    it("stays failing when a job passes after another failed, until the failed one is rerun green", async ({
      expect,
    }) => {
      const { world, land, finish, jobs, orchestrator, ...it } =
        await boot(THREE);
      const { sha, runId } = await land();
      await finish(runId, "test", "failed");
      const failing = await it.verifyStatus(sha);
      expect(failing).toMatchObject({
        state: "failing",
        description: "test failed",
      });
      const failed = (await jobs(runId)).get("test")!;
      expect(failing.targetUrl).toContain(`?job=${failed.id}`);
      await finish(runId, "checks", "done");
      await finish(runId, "e2e", "done");
      expect((await it.verifyStatus(sha)).state).toBe("failing");
      expect(await it.verified(sha)).toBe(false);

      const rerun = await orchestrator.rerun(
        world.projectId,
        runId,
        { failedOnly: true },
        world.owner,
      );
      expect((await it.verifyStatus(sha)).state).toBe("pending");
      await finish(rerun.id, "test", "done");
      expect((await it.verifyStatus(sha)).state).toBe("passing");
    });

    it("leaves the status to the latest run of the commit", async ({
      expect,
    }) => {
      const { world, land, finish, orchestrator, verifyStatus } = await boot(
        { a: "x", b: "y" },
        4,
      );
      const { sha, runId } = await land();
      await finish(runId, "a", "failed");
      const rerun = await orchestrator.rerun(
        world.projectId,
        runId,
        {},
        world.owner,
      );
      await finish(rerun.id, "a", "done");
      await finish(rerun.id, "b", "done");
      // A job of the first run, still going when it was rerun.
      await finish(runId, "b", "done");
      expect((await verifyStatus(sha)).state).toBe("passing");
    });

    it("fails when a needed job fails and the rest is skipped", async ({
      expect,
    }) => {
      const { land, finish, jobs, verifyStatus } = await boot(THREE);
      const { sha, runId } = await land();
      await finish(runId, "test", "done");
      await finish(runId, "checks", "failed");
      expect((await jobs(runId)).get("e2e")!.status).toBe("skipped");
      expect(await verifyStatus(sha)).toMatchObject({
        state: "failing",
        description: "checks failed",
      });
    });

    it("passes when the last job ends while the status of the one before is being written", async ({
      expect,
    }) => {
      const { world, land, finish, verifyStatus } = await boot({
        a: "x",
        b: "y",
      });
      const { sha, runId } = await land();
      // `a` read the jobs before `b` ended, and writes after it.
      const statuses = world.alepha.inject(
        CodeCommitStatusService,
      ) as PausedStatuses;
      statuses.beforeNext = () => finish(runId, "b", "done");
      await finish(runId, "a", "done");
      expect(statuses.beforeNext).toBeUndefined();
      expect((await verifyStatus(sha)).state).toBe("passing");
    });

    it("runs every job inside the slot of the job that asked for it", async ({
      expect,
    }) => {
      const { world, machine, orchestrator, land, jobs } = await boot(
        { a: "x", b: "y" },
        1,
      );
      const parent = await world.alepha.inject(HostJobService).start({
        projectId: world.projectId,
        machineId: machine.id,
        kind: "agent",
        input: {
          agent: "claude",
          hostLogin: true,
          workspace: "landing",
          source: { mode: "write", branch: "lore/land" },
          prompt: "land",
          timeoutSeconds: 600,
        },
      });
      const row = await world.alepha
        .inject(HostJobProbe)
        .hostJobs.getById(parent.id);
      await ackMachineCommand(world.alepha, row.machineId!, {
        id: row.commandId!,
        status: "running",
      });
      const { sha, runId } = await land();
      expect((await jobs(runId)).get("a")!.status).toBe("queued");
      const adopted = await orchestrator.runChild({
        projectId: world.projectId,
        pipelineSlug: "verify",
        ref: "lore/land",
        sha,
        parentJobId: parent.id,
      });
      expect(adopted.id).toBe(runId);
      const statuses = [...(await jobs(runId)).values()].map((j) => j.status);
      expect(statuses).toEqual(["running", "running"]);
    });

    it("runs a red verify, and never leaves the default branch open, on invalid jobs", async ({
      expect,
    }) => {
      const { world, land } = await boot({ test: { run: "x", needs: ["y"] } });
      const { runId } = await land();
      const config = await world.alepha
        .inject(LoreJsonService)
        .forProject(world.projectId);
      expect(config.verify).toMatch(/exit 1$/);
      expect(config.verifyMinutes).toBe(120);
      const [job] = Object.values(
        CiOrchestratorService.builtinVerify(config)?.jobs ?? {},
      );
      expect(job?.timeoutMinutes).toBe(120);
      const jobs = CiOrchestratorService.builtinVerify(config)!.jobs;
      expect(Object.keys(jobs)).toEqual(["verify"]);
      expect(jobs.verify!.steps.at(-1)!.run).toBe(config.verify);
      expect(runId).toBeTruthy();
    });
  });
});
