import type { TraceShellCard } from "@lore/core/schemas";
import { Alepha } from "alepha";
import { DateTimeProvider } from "alepha/datetime";
import { describe, it } from "vitest";

import {
  ChatStreamParser,
  type TurnStreamState,
} from "../src/api/services/ChatStreamParser.ts";

/**
 * What a job's commands say of themselves while they run (#Q6543), read from
 * the lines Bay writes in the job's log between the agent's own.
 */
describe("ChatStreamParser: a command's live progress (#Q6543)", () => {
  const T0 = Date.parse("2026-12-29T22:48:39.000Z");
  const at = (seconds: number) => new Date(T0 + seconds * 1000).toISOString();

  const setup = (options: { agentCli?: string; keepsTasks?: boolean } = {}) => {
    const alepha = Alepha.create();
    alepha.inject(DateTimeProvider).pause();
    const parser = alepha.inject(ChatStreamParser);
    const state: TurnStreamState = {
      text: "",
      baseText: "",
      assistantFallback: "",
      sawStreamDelta: false,
      keepNarration: true,
      keepsTasks: options.keepsTasks ?? true,
      tools: [],
      lastTextFlushedAt: 0,
    };
    const read = (...events: object[]) =>
      parser.parseTurnLines(
        options.agentCli ?? "claude",
        events.map((event) => {
          const line = JSON.stringify(event);
          return { line, bytes: line.length + 1 };
        }),
        state,
      );
    const run = (index = 0) =>
      (state.tools[index]?.card as TraceShellCard | undefined)?.run;
    return { parser, state, read, run };
  };

  const call = (id: string, command: string, seconds: number) => ({
    type: "assistant",
    timestamp: at(seconds),
    message: {
      content: [{ type: "tool_use", id, name: "Bash", input: { command } }],
    },
  });
  const answered = (
    id: string,
    content: string,
    seconds: number,
    is_error = false,
  ) => ({
    type: "user",
    timestamp: at(seconds),
    message: {
      content: [{ type: "tool_result", tool_use_id: id, content, is_error }],
    },
  });
  const progress = (seconds: number, body: object) => ({
    type: "bay_progress",
    at: at(seconds),
    v: 1,
    ...body,
  });
  const steps = (
    seconds: number,
    list: Array<[name: string, state: string, ms?: number]>,
    state = "running",
    run = "v1",
  ) =>
    progress(seconds, {
      run,
      kind: "steps",
      state,
      command: "alepha verify",
      folder: "lore",
      steps: list.map(([name, state, ms]) => ({ name, state, ms })),
    });
  const tests = (
    seconds: number,
    run: string,
    counts: Record<string, unknown> = {},
  ) =>
    progress(seconds, {
      run,
      kind: "tests",
      state: "running",
      folder: "lore",
      files: 100,
      filesDone: 0,
      filesFailed: 0,
      passed: 0,
      failed: 0,
      skipped: 0,
      ...counts,
    });

  it("puts a check's steps on the command that runs it", ({ expect }) => {
    const { read, run } = setup();
    read(
      call("t0", "sleep 100", 0),
      call("t1", "cd lore && yarn v", 0),
      steps(1, [
        ["lint", "running"],
        ["test", "pending"],
      ]),
      progress(2, { run: "v1", kind: "output", step: 0, lines: ["42 files"] }),
    );
    expect(run(0)).toBeUndefined();
    expect(run(1)?.checks).toEqual([
      {
        run: "v1",
        command: "alepha verify",
        folder: "lore",
        state: "running",
        startedAt: at(1),
        steps: [
          {
            name: "lint",
            state: "running",
            startedAt: at(1),
            output: ["42 files"],
          },
          { name: "test", state: "pending" },
        ],
      },
    ]);

    read(
      steps(
        9,
        [
          ["lint", "passed", 6000],
          ["test", "passed", 2000],
        ],
        "passed",
      ),
      answered("t1", "ok", 10),
    );
    expect(run(1)?.checks?.[0]).toMatchObject({ state: "passed", ms: 8000 });
    expect(run(1)?.checks?.[0]?.steps[0]?.output).toBeUndefined();
  });

  it("puts the tests of a check inside its step", ({ expect }) => {
    const { read, run } = setup();
    read(
      call("t1", "yarn v", 0),
      steps(1, [
        ["lint", "passed", 900],
        ["test", "running"],
      ]),
      tests(3, "w1", { parent: "v1:1", filesDone: 40, passed: 310, failed: 1 }),
      progress(4, {
        run: "w1",
        parent: "v1:1",
        kind: "failure",
        name: "stops a turn",
        file: "lore/chat/Wakes.spec.ts",
        line: 88,
        message: "Test timed out in 5000ms.",
      }),
    );
    const step = run()?.checks?.[0]?.steps[1];
    expect(step?.tests?.shards[0]).toMatchObject({ filesDone: 40, failed: 1 });
    expect(step?.tests?.failures).toEqual([
      {
        name: "stops a turn",
        file: "lore/chat/Wakes.spec.ts",
        line: 88,
        message: "Test timed out in 5000ms.",
      },
    ]);
    expect(run()?.tests).toBeUndefined();
  });

  it("shows a nested check's tests in the step that started it", ({
    expect,
  }) => {
    const { read, run } = setup();
    read(
      call("t1", "yarn v", 0),
      steps(1, [["test", "running"]]),
      progress(2, {
        run: "v2",
        parent: "v1:0",
        kind: "steps",
        state: "running",
        command: "alepha test",
        folder: "lore/apps/lore",
        steps: [{ name: "vitest", state: "running" }],
      }),
      tests(3, "w1", { parent: "v2:0", filesDone: 5 }),
    );
    expect(run()?.checks).toHaveLength(1);
    expect(run()?.checks?.[0]?.steps[0]?.tests?.shards).toHaveLength(1);
  });

  it("counts only as something that can wait, unless a step moves or a test fails", ({
    expect,
  }) => {
    const { read } = setup();
    expect(
      read(call("t1", "yarn vitest run", 0), tests(1, "w1")).toolChanged,
    ).toBe(true);
    expect(read(tests(4, "w1", { filesDone: 9 }))).toMatchObject({
      toolChanged: false,
      progressChanged: true,
    });
    expect(
      read(
        progress(5, {
          run: "w1",
          kind: "failure",
          name: "a",
          file: "a.spec.ts",
          message: "no",
        }),
      ).toolChanged,
    ).toBe(true);
    expect(read(tests(6, "w1", { state: "passed" })).toolChanged).toBe(true);
  });

  it("keeps shards run one after the other on one step", ({ expect }) => {
    const { read, run, state } = setup();
    const both = () =>
      run(0)?.tests?.shards.map((it) => `${it.shard} ${it.state}`);
    read(
      call("t1", "for i in 1 2; do npx vitest run --shard=$i/2; done", 0),
      tests(1, "s1", { shard: "1/2" }),
      tests(20, "s1", { shard: "1/2", state: "passed", ms: 19_000 }),
      tests(21, "s2", { shard: "2/2" }),
    );
    expect(state.tools).toHaveLength(1);
    expect(both()).toEqual(["1/2 passed", "2/2 running"]);
  });

  it("goes on with a detached suite when its next shard starts", ({
    expect,
  }) => {
    const { read, run, state } = setup();
    read(
      tests(1, "s1", { shard: "1/2" }),
      tests(20, "s1", { shard: "1/2", state: "passed", ms: 19_000 }),
    );
    expect(state.tools[0]?.state).toBe("done");
    read(tests(21, "s2", { shard: "2/2" }));
    expect(state.tools).toHaveLength(1);
    expect(state.tools[0]?.state).toBe("running");
    expect(run(0)?.tests?.shards).toHaveLength(2);
  });

  it("shows the shards of a suite as one, whatever started each", ({
    expect,
  }) => {
    const { read, run, state } = setup();
    read(
      call("t1", "npx vitest run --shard=2/3", 0),
      tests(1, "s2", { shard: "2/3" }),
      call("t2", "npx vitest run --shard=1/3", 2),
      tests(3, "s1", { shard: "1/3" }),
    );
    expect(run(0)?.tests?.shards.map((it) => it.shard)).toEqual(["1/3", "2/3"]);
    expect(run(1)).toBeUndefined();
    // The same shard again is another run of the suite.
    read(call("t3", "npx vitest run --shard=1/3", 5));
    read(tests(6, "s1b", { shard: "1/3" }));
    expect(state.tools.filter((it) => "run" in (it.card ?? {}))).toHaveLength(
      2,
    );
  });

  it("gives a run nothing started a step of its own, until it ends", ({
    expect,
  }) => {
    const { parser, read, run, state } = setup();
    read(call("t1", "nohup yarn vitest run &", 0), answered("t1", "", 1), {
      type: "result",
      subtype: "success",
      result: "",
      written_at: at(2),
    });
    read(tests(5, "w1"));
    expect(state.tools).toHaveLength(2);
    expect(state.tools[1]).toMatchObject({
      name: "Bash",
      state: "running",
      background: true,
      startedAt: at(5),
    });
    expect(parser.waitsOnTasks(state)).toBe(true);
    expect(state.waits).toEqual([{ from: at(5) }]);

    read(tests(65, "w1", { state: "failed", filesDone: 100, failed: 2 }));
    expect(state.tools[1]).toMatchObject({
      state: "failed",
      durationMs: 60_000,
    });
    expect(run(1)?.tests?.shards[0]?.state).toBe("failed");
    expect(state.waits).toEqual([{ from: at(5), to: at(65) }]);
  });

  it("closes what its command left running, and takes a late last line", ({
    expect,
  }) => {
    const { read, run, state } = setup();
    read(
      call("t1", "yarn v", 0),
      steps(1, [
        ["lint", "failed", 900],
        ["check", "running"],
      ]),
      answered("t1", "Exit code 1\nlint failed", 5, true),
    );
    expect(run()?.checks?.[0]).toMatchObject({ state: "stopped", ms: 4000 });
    expect(run()?.checks?.[0]?.steps[1]?.state).toBe("stopped");
    expect(state.tools[0]?.card).toMatchObject({
      exitCode: 1,
      outputTail: ["lint failed"],
    });

    read(
      steps(
        6,
        [
          ["lint", "failed", 900],
          ["check", "running"],
        ],
        "failed",
      ),
    );
    expect(state.tools[0]?.state).toBe("failed");
    expect(run()?.checks?.[0]).toMatchObject({ state: "failed" });
    expect(run()?.checks?.[0]?.steps[1]?.state).toBe("stopped");
  });

  it("runs again when its tests go on without the command", ({ expect }) => {
    const { read, state } = setup();
    read(
      call("t1", "(yarn vitest run &)", 0),
      tests(1, "w1"),
      answered("t1", "", 2),
      tests(9, "w1", { filesDone: 10 }),
    );
    expect(state.tools[0]).toMatchObject({ state: "running" });
    expect(state.tools[0]?.durationMs).toBeUndefined();
    read(tests(30, "w1", { state: "passed", filesDone: 100 }));
    expect(state.tools[0]).toMatchObject({ state: "done", durationMs: 30_000 });
  });

  it("closes everything when the job ends", ({ expect }) => {
    const { parser, read, run, state } = setup();
    read(
      call("t1", "yarn v", 0),
      steps(1, [["test", "running"]]),
      tests(2, "w1", { parent: "v1:0" }),
    );
    parser.endRunning(state, "failed", T0 + 61_000);
    const check = run()?.checks?.[0];
    expect(check?.state).toBe("stopped");
    expect(check?.steps[0]?.state).toBe("stopped");
    expect(check?.steps[0]?.tests?.shards[0]?.state).toBe("stopped");
  });

  it("reads them in an ACP agent's log too", ({ expect }) => {
    const { read, run, state } = setup({ agentCli: "copilot" });
    read(
      {
        method: "session/update",
        params: {
          update: {
            sessionUpdate: "tool_call",
            toolCallId: "c1",
            kind: "execute",
            title: "yarn v",
            status: "in_progress",
            rawInput: { command: "yarn v" },
          },
        },
      },
      steps(1, [["lint", "running"]]),
    );
    expect(state.tools).toHaveLength(1);
    expect(run()?.checks?.[0]?.steps[0]?.name).toBe("lint");
  });

  it("leaves out a malformed line, and every line of a chat", ({ expect }) => {
    const job = setup();
    job.read(
      call("t1", "yarn v", 0),
      progress(1, { run: "v1", kind: "steps", state: "running" }),
      progress(1, { run: "v9", kind: "output", step: 0, lines: ["lost"] }),
    );
    expect(job.run()).toBeUndefined();
    const chat = setup({ keepsTasks: false });
    chat.read(call("t1", "yarn v", 0), steps(1, [["lint", "running"]]));
    expect(chat.run()).toBeUndefined();
  });
});
