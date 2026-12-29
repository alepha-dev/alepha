import { JobCheckTimesService, JobSessionService } from "@lore/chat/api";
import { AgentAccountService, HostJobService } from "@lore/core/api";
import type { TraceShellCard } from "@lore/core/schemas";
import {
  ackMachineCommand,
  endTestJob,
  setTestRunners,
} from "@lore/core/testing/machines";
import { PromptController } from "@lore/prompts/api";
import { DateTimeProvider } from "alepha/datetime";
import { afterEach, beforeEach, describe, it } from "vitest";

import {
  type AutomationWorld,
  automationWorld,
} from "./fixtures/automationWorld.ts";

/**
 * A job's check is drawn while it runs (#E265, #Q6543): its steps are stored
 * on the command's step, and the next job of the project knows how long they
 * take and which are left.
 */
describe("Job session progress (#E265, #Q6543)", () => {
  let w: AutomationWorld;

  beforeEach(async () => {
    w = await automationWorld({
      APP_SECRET: "test-secret-for-sealing-job-progress-spec-0123456789abcdef",
    });
    t0 = w.alepha.inject(DateTimeProvider).nowMillis() - 280_000;
    await setTestRunners(w.alepha, w.machineId, {
      lanes: { write: 1, read: 1, chat: 4 },
      tools: [{ name: "claude", kind: "agent", found: true, version: "2" }],
    });
    await w.alepha.inject(AgentAccountService).create(
      w.projectId,
      {
        agent: "claude",
        kind: "subscription",
        name: "Work Claude",
        secret: "sk-ant-oat01-test-key-0123456789",
      },
      w.owner,
    );
    await w.alepha.inject(PromptController).createPrompt.run(
      {
        params: { projectId: w.projectId },
        body: { name: "check", title: "check", text: "Go.", source: "none" },
      },
      { user: w.owner },
    );
  });

  afterEach(async () => {
    await w.alepha.stop();
  });

  const start = async () => {
    const jobs = w.alepha.inject(HostJobService);
    const run = await w.alepha.inject(PromptController).runPrompt.run(
      {
        params: { projectId: w.projectId, name: "check" },
        body: {},
      },
      { user: w.owner },
    );
    await jobs.pump(w.hostId);
    const { commandId } = await w.repos.jobs.getById(run.jobId!);
    await ackMachineCommand(w.alepha, w.machineId, {
      id: commandId!,
      status: "running",
    });
    const machine = await w.repos.machines.getById(w.machineId);
    let offset = 0;
    const say = async (...events: object[]) => {
      const data = events.map((it) => `${JSON.stringify(it)}\n`).join("");
      await jobs.appendLog(machine, {
        type: "log",
        id: commandId!,
        stream: "stdout",
        data,
        offset,
      });
      offset += Buffer.byteLength(data);
      await w.alepha.inject(JobSessionService).settled();
    };
    const shown = async () => {
      const answer = await w.repos.chatMessages.findOne({
        where: { roomId: { eq: run.roomId! }, agent: { eq: "runner" } },
      });
      const step = answer?.agentRun?.tools?.[0];
      return {
        step,
        check: (step?.card as TraceShellCard | undefined)?.run?.checks?.[0],
      };
    };
    const end = async () => {
      await endTestJob(w.alepha, w.machineId, commandId!, {
        status: "done",
        exitCode: 0,
      });
      await w.alepha.inject(JobSessionService).settled();
    };
    return { say, shown, end };
  };

  let t0 = 0;
  const at = (seconds: number) => new Date(t0 + seconds * 1000).toISOString();
  const verify = {
    type: "assistant",
    message: {
      content: [
        {
          type: "tool_use",
          id: "t1",
          name: "Bash",
          input: { command: "yarn v" },
        },
      ],
    },
  };
  const steps = (
    run: string,
    seconds: number,
    state: string,
    list: Array<[string, string, number?]>,
  ) => ({
    type: "bay_progress",
    at: at(seconds),
    v: 1,
    run,
    kind: "steps",
    state,
    command: "alepha verify",
    folder: "lore",
    steps: list.map(([name, state, ms]) => ({ name, state, ms })),
  });

  it("stores each step as it moves, and the next run knows what is left", async ({
    expect,
  }) => {
    const first = await start();
    await first.say(verify, steps("v1", 0, "running", [["lint", "running"]]));
    expect((await first.shown()).check).toMatchObject({
      state: "running",
      steps: [{ name: "lint", state: "running" }],
    });
    await first.say(
      steps("v1", 100, "running", [
        ["lint", "passed", 40_000],
        ["test", "running"],
      ]),
      steps("v1", 100, "passed", [
        ["lint", "passed", 40_000],
        ["test", "passed", 60_000],
      ]),
    );
    expect((await first.shown()).check).toMatchObject({
      state: "passed",
      ms: 100_000,
    });
    await first.end();

    const second = await start();
    await second.say(
      verify,
      steps("v2", 200, "running", [["lint", "running"]]),
    );
    expect((await second.shown()).check).toMatchObject({
      usualMs: 100_000,
      steps: [
        { name: "lint", state: "running", usualMs: 40_000 },
        { name: "test", state: "pending", usualMs: 60_000 },
      ],
    });
    await second.end();
    expect((await second.shown()).check).toMatchObject({ state: "stopped" });
  });

  it("averages a check's times, and leaves out one that failed", async ({
    expect,
  }) => {
    const times = w.alepha.inject(JobCheckTimesService);
    const check = (state: "passed" | "failed", ms: number) => ({
      run: "v",
      command: "alepha verify",
      state,
      startedAt: at(0),
      ms,
      steps: [{ name: "lint", state, ms }],
    });
    await times.record(w.projectId, check("passed", 100));
    await times.record(w.projectId, check("failed", 9_000));
    await times.record(w.projectId, check("passed", 200));
    expect(
      await times.usual(w.projectId, { command: "alepha verify" }),
    ).toEqual({ ms: 150, steps: [{ name: "lint", ms: 150 }] });
  });
});
