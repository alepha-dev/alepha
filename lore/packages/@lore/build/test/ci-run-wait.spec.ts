import {
  HostJobService,
  JobKeyService,
  MachineCommandTransport,
} from "@lore/core/api";
import { hostJobs } from "@lore/core/schemas";
import {
  ackMachineCommand,
  createTestMachine,
  setTestRunners,
} from "@lore/core/testing/machines";
import { RuntimeViolationRecorder } from "alepha";
import { DateTimeProvider } from "alepha/datetime";
import { $repository, ormRulesOptions } from "alepha/orm";
import { NodeHttpServerProvider } from "alepha/server";
import { afterEach, describe, it } from "vitest";

import { CiPipelineService, codeCiRuns } from "../src/api/index.ts";
import { bootCodeRepo, type CodeRepoContext } from "./fixtures/codeRepo.ts";

class RecordingTransport extends MachineCommandTransport {
  override async push(): Promise<boolean> {
    return true;
  }
}

class WaitProbe {
  public readonly hostJobs = $repository(hostJobs);
  public readonly runs = $repository(codeCiRuns);
}

/**
 * A clock whose waits take no time once frozen: each one moves the clock by
 * what it was asked to wait.
 *
 * ⚠️ Only the tool's own waits. The queue workers and the crons wait on this
 * clock too, with a `signal`: skipped, their idle loop would spin on
 * microtasks and the event loop, vitest's timeout included, never run again.
 */
class SkippingClock extends DateTimeProvider {
  /**
   * Set to start: the instant the clock then stands at, but for its waits.
   */
  public frozenAt?: number;
  public readonly waits: number[] = [];
  public onWait?: (count: number) => Promise<void>;
  protected skipped = 0;

  public override nowMillis(): number {
    return this.frozenAt === undefined
      ? super.nowMillis()
      : this.frozenAt + this.skipped;
  }

  public override wait(
    ...args: Parameters<DateTimeProvider["wait"]>
  ): Promise<void> {
    if (this.frozenAt === undefined || args[1]?.signal) {
      return super.wait(...args);
    }
    const ms = this.duration(args[0]).asMilliseconds();
    this.waits.push(ms);
    this.skipped += ms;
    return this.onWait?.(this.waits.length) ?? Promise.resolve();
  }
}

interface Answer {
  done: boolean;
  run: { id: string; status: string; jobs: Array<Record<string, unknown>> };
}

/**
 * `ci_run` waiting for its run (#Q6061): what the wait reads, and that it
 * answers what a call without one would.
 */
describe("ci_run with waitSeconds (#Q6061)", () => {
  let ctx: CodeRepoContext | undefined;

  afterEach(async () => {
    await ctx?.stop();
    ctx = undefined;
  });

  const boot = async () => {
    const world = await bootCodeRepo({
      mcp: true,
      probes: [WaitProbe],
      providers: [
        RuntimeViolationRecorder,
        { provide: MachineCommandTransport, use: RecordingTransport },
        { provide: DateTimeProvider, use: SkippingClock },
      ],
    });
    ctx = world;
    const probe = world.alepha.inject(WaitProbe);
    const clock = world.alepha.inject(DateTimeProvider) as SkippingClock;
    const violations = world.alepha.inject(RuntimeViolationRecorder);

    const machine = await createTestMachine(world.alepha, {
      projectId: world.projectId,
      slug: "runner-wait",
    });
    await setTestRunners(world.alepha, machine.id, {
      lanes: { write: 1, read: 1, chat: 1 },
    });
    world.history.commit("init", { "README.md": "v1\n" });
    world.history.checkout("-b", "feat/wait");
    world.history.commit("feat", { "src/index.ts": "export {};\n" });
    world.history.push();
    await world.alepha.inject(CiPipelineService).create(
      world.projectId,
      {
        slug: "verify",
        name: "Verify",
        triggers: { pull_request: {} },
        jobs: { test: { steps: [{ name: "Run", run: "echo ok" }] } },
      },
      world.owner,
    );
    const parent = await world.alepha.inject(HostJobService).start({
      projectId: world.projectId,
      machineId: machine.id,
      kind: "agent",
      startedBy: world.owner.id,
      input: {
        agent: "claude",
        hostLogin: true,
        workspace: "wait-test",
        source: { mode: "write", branch: "feat/wait" },
        prompt: "work",
        timeoutSeconds: 600,
      },
    });
    const row = await probe.hostJobs.getById(parent.id);
    await ackMachineCommand(world.alepha, row.machineId!, {
      id: row.commandId!,
      status: "running",
    });
    const token = await world.alepha.inject(JobKeyService).mint(parent, {});
    const baseUrl = world.alepha.inject(NodeHttpServerProvider).hostname;

    const ciRun = async (waitSeconds: number): Promise<Answer> => {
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
          params: {
            name: "ci_run",
            arguments: {
              project: world.projectId,
              pipeline: "verify",
              ref: "feat/wait",
              waitSeconds,
            },
          },
        }),
      });
      const json = (await res.json()) as {
        result: { content: Array<{ text: string }> };
      };
      return JSON.parse(json.result.content[0]!.text) as Answer;
    };
    // The run every later call adopts.
    const { run } = await ciRun(0);
    return { world, probe, clock, violations, ciRun, runId: run.id };
  };

  it("reads only the status while it waits, 8 times at most", async ({
    expect,
  }) => {
    const { world, clock, violations, ciRun } = await boot();
    clock.frozenAt = clock.nowMillis();

    violations.clear();
    const full = await ciRun(30);
    violations.expectNone("db.repeated-query");
    violations.expectNone("db.too-many-queries");
    expect(full.done).toBe(false);
    expect(clock.waits.reduce((sum, ms) => sum + ms, 0)).toBe(30_000);
    expect(clock.waits).toHaveLength(8);

    // Every request over the limit reports what it measured, so a limit
    // of one is a count.
    world.alepha.store.mut(ormRulesOptions, (current) => ({
      ...current,
      "db.too-many-queries": { enabled: true, limit: 1, coldStartLimit: 1 },
    }));
    const count = async (waitSeconds: number): Promise<number> => {
      violations.clear();
      await ciRun(waitSeconds);
      await expect
        .poll(() => violations.of("db.too-many-queries").length)
        .toBe(1);
      return violations.expectOne("db.too-many-queries").measured;
    };
    const none = await count(0);
    const waited = await count(30);
    expect(waited).toBeLessThan(60);
    // One statement per read, then the detail built once: its repository,
    // its run, its jobs and their machines.
    expect(waited - none).toBeLessThanOrEqual(8 + 4);
  });

  it("answers the whole detail of a run that ends during the wait, at once", async ({
    expect,
  }) => {
    const { probe, clock, ciRun, runId } = await boot();
    const before = await ciRun(0);
    clock.frozenAt = clock.nowMillis();
    clock.onWait = async (count) => {
      if (count !== 3) return;
      await probe.runs.updateById(runId, { status: "succeeded" });
    };
    const ended = await ciRun(30);
    expect(clock.waits).toEqual([1000, 2000, 3000]);
    expect(ended.done).toBe(true);
    expect(ended.run.id).toBe(runId);
    expect(ended.run.status).toBe("succeeded");
    expect(ended.run.jobs).toEqual(before.run.jobs);
  });

  it("answers a run still going after the wait as a call without one does", async ({
    expect,
  }) => {
    const { clock, ciRun } = await boot();
    clock.frozenAt = clock.nowMillis();
    const still = await ciRun(4);
    // The last wait stops at the deadline.
    expect(clock.waits).toEqual([1000, 2000, 1000]);
    expect(still.done).toBe(false);
    expect(still).toEqual(await ciRun(0));
  });
});
