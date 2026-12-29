import { Alepha } from "alepha";
import { DateTimeProvider } from "alepha/datetime";
import { describe, it } from "vitest";

import {
  ChatStreamParser,
  type TurnStreamState,
} from "../src/api/services/ChatStreamParser.ts";

/**
 * A command a job runs in the background (#Q6540): the events are Claude
 * Code's own, as a job's log holds them.
 */
describe("ChatStreamParser: background commands (#Q6540)", () => {
  const T0 = Date.parse("2026-12-29T22:48:39.000Z");
  const at = (seconds: number) => new Date(T0 + seconds * 1000).toISOString();

  const setup = (keepsTasks = true) => {
    const alepha = Alepha.create();
    alepha.inject(DateTimeProvider).pause();
    const parser = alepha.inject(ChatStreamParser);
    const state: TurnStreamState = {
      text: "",
      baseText: "",
      assistantFallback: "",
      sawStreamDelta: false,
      keepNarration: true,
      keepsTasks,
      tools: [],
      lastTextFlushedAt: 0,
    };
    const read = (...events: object[]) =>
      parser.parseTurnLines(
        "claude",
        events.map((event) => {
          const line = JSON.stringify(event);
          return { line, bytes: line.length + 1 };
        }),
        state,
      );
    return { parser, state, read };
  };

  const call = (id: string, command: string, seconds: number) => ({
    type: "assistant",
    timestamp: at(seconds),
    message: {
      content: [
        {
          type: "tool_use",
          id,
          name: "Bash",
          input: { command, run_in_background: true },
        },
      ],
    },
  });
  const started = (id: string, task: string, seconds: number, bg = true) => ({
    type: "system",
    subtype: "task_started",
    task_id: task,
    tool_use_id: id,
    description: "yarn build",
    is_backgrounded: bg,
    task_type: "local_bash",
    written_at: at(seconds),
  });
  const answered = (id: string, text: string, seconds: number) => ({
    type: "user",
    timestamp: at(seconds),
    message: {
      content: [{ type: "tool_result", tool_use_id: id, content: text }],
    },
  });
  const tasks = (seconds: number, ...ids: string[]) => ({
    type: "system",
    subtype: "background_tasks_changed",
    tasks: ids.map((task_id) => ({ task_id, task_type: "local_bash" })),
    written_at: at(seconds),
  });
  const notified = (
    id: string,
    task: string,
    seconds: number,
    exit = 0,
    status = "completed",
  ) => ({
    type: "system",
    subtype: "task_notification",
    task_id: task,
    tool_use_id: id,
    status,
    summary: `Background command "yarn build" ${status} (exit code ${exit})`,
    written_at: at(seconds),
  });
  const result = (seconds: number) => ({
    type: "result",
    subtype: "success",
    result: "Waiting.",
    written_at: at(seconds),
  });
  const RUNNING =
    "Command running in background with ID: b1. Output is being written to: /tmp/b1.output";

  it("runs until its task ends, not until the call answered", ({ expect }) => {
    const { state, read } = setup();
    read(
      call("t1", "yarn build", 0),
      tasks(0, "b1"),
      started("t1", "b1", 0),
      answered("t1", RUNNING, 1),
    );
    expect(state.tools[0]).toMatchObject({
      state: "running",
      background: true,
    });
    expect(state.tools[0]?.preview).toBeUndefined();

    read(notified("t1", "b1", 67), tasks(67));
    expect(state.tools[0]).toMatchObject({ state: "done", durationMs: 67_000 });
  });

  it("waits on it once the turn ended, and works again at the next one", ({
    expect,
  }) => {
    const { parser, state, read } = setup();
    read(
      call("t1", "yarn build", 0),
      started("t1", "b1", 0),
      answered("t1", RUNNING, 1),
      result(5),
    );
    expect(state.tools[0]?.state).toBe("running");
    expect(parser.waitsOnTasks(state)).toBe(true);
    expect(state.waits).toEqual([{ from: at(5) }]);

    read(notified("t1", "b1", 65), {
      type: "user",
      timestamp: at(66),
      message: { content: "<task-notification>" },
    });
    expect(state.waits).toEqual([{ from: at(5), to: at(65) }]);
    expect(state.finishedAt).toBeUndefined();
    expect(parser.waitsOnTasks(state)).toBe(false);
  });

  it("fails on a non-zero exit code", ({ expect }) => {
    const { state, read } = setup();
    read(
      call("t1", "yarn build", 0),
      started("t1", "b1", 0),
      answered("t1", RUNNING, 1),
      notified("t1", "b1", 9, 1),
    );
    expect(state.tools[0]).toMatchObject({ state: "failed", durationMs: 9000 });
  });

  it("ends when the list of tasks no longer names it", ({ expect }) => {
    const { state, read } = setup();
    read(
      call("t1", "yarn build", 0),
      started("t1", "b1", 0),
      answered("t1", RUNNING, 1),
      tasks(30),
    );
    expect(state.tools[0]).toMatchObject({ state: "done", durationMs: 30_000 });
  });

  it("runs again when a foreground command is moved to the background", ({
    expect,
  }) => {
    const { state, read } = setup();
    read(
      call("t1", "yarn build", 0),
      started("t1", "b1", 0, false),
      answered("t1", RUNNING, 120),
      tasks(120, "b1"),
    );
    expect(state.tools[0]).toMatchObject({
      state: "running",
      background: true,
    });
    expect(state.tools[0]?.durationMs).toBeUndefined();
  });

  it("leaves a foreground command to its answer", ({ expect }) => {
    const { state, read } = setup();
    read(
      call("t1", "ls", 0),
      started("t1", "b1", 0, false),
      notified("t1", "b1", 2),
      answered("t1", "a\nb", 3),
    );
    expect(state.tools[0]).toMatchObject({
      state: "done",
      durationMs: 3000,
      preview: "a\nb",
    });
    expect(state.tools[0]?.background).toBeUndefined();
  });

  it("ends a chat's steps with its turn", ({ expect }) => {
    const { state, read } = setup(false);
    read(
      call("t1", "yarn build", 0),
      started("t1", "b1", 0),
      answered("t1", RUNNING, 1),
      result(5),
    );
    expect(state.tools[0]?.state).toBe("done");
    expect(state.waits).toBeUndefined();
  });

  it("closes what still runs when the job ends", ({ expect }) => {
    const { parser, state, read } = setup();
    read(
      call("t1", "yarn build", 0),
      started("t1", "b1", 0),
      answered("t1", RUNNING, 1),
      result(5),
    );
    parser.endRunning(state, "failed", T0 + 60_000);
    expect(state.tools[0]).toMatchObject({
      state: "failed",
      durationMs: 60_000,
    });
    expect(state.waits).toEqual([{ from: at(5), to: at(60) }]);
  });
});
