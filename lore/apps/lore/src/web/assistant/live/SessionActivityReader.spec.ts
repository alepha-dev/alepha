import type { ChatMessageResource } from "@lore/chat/schemas";
import { describe, it } from "vitest";

import { SessionActivityReader } from "./SessionActivityReader.ts";

/**
 * Where a job's time went (#Q6544).
 */
describe("SessionActivityReader (#Q6544)", () => {
  const start = Date.parse("2026-12-30T10:00:00.000Z");
  const at = (seconds: number) =>
    new Date(start + seconds * 1000).toISOString();
  const answer = (run: Record<string, unknown>) =>
    [
      { agentRun: { mentionerId: "m", startedAt: at(0), ...run } },
    ] as unknown as ChatMessageResource[];
  const tool = (from: number, seconds?: number, over = {}) => ({
    name: "Bash",
    state: seconds === undefined ? "running" : "done",
    startedAt: at(from),
    ...(seconds === undefined ? {} : { durationMs: seconds * 1000 }),
    ...over,
  });
  const totals = (thinking: number, commands: number, waiting: number) => ({
    thinking: thinking * 1000,
    commands: commands * 1000,
    waiting: waiting * 1000,
  });

  it("splits a run between thinking, commands and waiting", ({ expect }) => {
    const read = SessionActivityReader.read(
      answer({
        status: "running",
        tools: [
          tool(10, 20),
          // Two at once count once.
          tool(15, 5),
          tool(40, undefined, { background: true }),
        ],
        waits: [{ from: at(60) }],
      }),
      start + 120_000,
    );
    expect(read?.totals).toEqual(totals(40, 20, 60));
    expect(read?.totalMs).toBe(120_000);
    expect(read?.parts.map((it) => it.kind)).toEqual([
      "thinking",
      "commands",
      "thinking",
      "waiting",
    ]);
  });

  it("grows with the call in flight, and stops with the run", ({ expect }) => {
    const running = answer({ status: "running", tools: [tool(30)] });
    expect(SessionActivityReader.read(running, start + 90_000)?.totals).toEqual(
      totals(30, 60, 0),
    );
    const done = answer({
      status: "done",
      finishedAt: at(50),
      tools: [tool(30, 10)],
    });
    expect(SessionActivityReader.read(done, start + 900_000)?.totals).toEqual(
      totals(40, 10, 0),
    );
  });

  it("counts a question to a person as waiting", ({ expect }) => {
    const paused = answer({ status: "paused", tools: [tool(20)] });
    expect(SessionActivityReader.read(paused, start + 60_000)?.totals).toEqual(
      totals(20, 0, 40),
    );
  });

  it("cuts a long run in a bounded number of parts", ({ expect }) => {
    const tools = Array.from({ length: 900 }, (_, i) => tool(i * 4, 1));
    const read = SessionActivityReader.read(
      answer({ status: "running", tools }),
      start + 3_600_000,
    );
    expect(read?.totals).toEqual(totals(2700, 900, 0));
    expect(read!.parts.length).toBeLessThanOrEqual(SessionActivityReader.SLOTS);
  });
});
