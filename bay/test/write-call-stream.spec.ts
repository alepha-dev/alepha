import { describe, expect, it } from "bun:test";

import { StreamRedactor } from "../src/runners/redact.ts";
import { WriteCallStream } from "../src/runners/WriteCallStream.ts";

const CREATE = "mcp__lore__quest_create";

const event = (value: Record<string, unknown>, more = {}) =>
  JSON.stringify({ type: "stream_event", event: value, ...more });

const start = (name = CREATE, index = 1) =>
  event({
    type: "content_block_start",
    index,
    content_block: { type: "tool_use", id: "tu_1", name, input: {} },
  });

const piece = (partial_json: string, index = 1, more = {}) =>
  event(
    {
      type: "content_block_delta",
      index,
      delta: { type: "input_json_delta", partial_json },
    },
    more,
  );

const setup = (secrets: string[] = []) => {
  const clock = { now: 0 };
  const lines: string[] = [];
  const calls = new WriteCallStream(
    (line) => lines.push(line),
    () => new StreamRedactor(secrets),
    () => clock.now,
  );
  const text = () =>
    lines
      .map((line) => JSON.parse(line).event.delta?.partial_json ?? "")
      .join("");
  return { clock, lines, calls, text };
};

describe("the calls a job writes (#Q6590)", () => {
  it("keeps a quest's input, merged, and drops every other partial message", () => {
    const { clock, lines, calls, text } = setup();
    const taken = [
      event({ type: "message_start" }),
      event({
        type: "content_block_delta",
        index: 0,
        delta: { type: "text_delta", text: "I file it" },
      }),
      start("Edit", 0),
      piece('{"file_path"', 0),
    ];
    for (const line of taken) expect(calls.line(line)).toBe(true);
    expect(lines).toEqual([]);

    calls.line(start());
    for (let i = 0; i < 40; i += 1) {
      clock.now += 50;
      calls.line(piece("ab"));
    }
    // The start, then one line every 400 ms of the two seconds.
    expect(lines).toHaveLength(6);
    expect(text()).toBe("ab".repeat(40));
    expect(lines.every((line) => line.endsWith("\n"))).toBe(true);
  });

  it("leaves any other line to the log", () => {
    const { lines, calls } = setup();
    expect(calls.line('{"type":"assistant","message":{}}')).toBe(false);
    expect(calls.line('not json with "stream_event"')).toBe(false);
    expect(
      calls.line('{"type":"user","message":"about \\"stream_event\\""}'),
    ).toBe(false);
    expect(lines).toEqual([]);
  });

  it("ends with its block, and reads no subagent's", () => {
    const { clock, lines, calls } = setup();
    calls.line(start());
    clock.now = 500;
    expect(calls.line(piece("x", 1, { parent_tool_use_id: "tu_0" }))).toBe(
      true,
    );
    calls.line(piece("x", 2));
    calls.line(event({ type: "content_block_stop", index: 1 }));
    calls.line(piece("x"));
    expect(lines).toHaveLength(1);
  });

  it("hides a secret written in several pieces", () => {
    const secret = "sk-ant-oat01-abcdefghijklmnop";
    const { clock, calls, text } = setup([secret]);
    calls.line(start());
    for (const letters of `the key ${secret} is mine`.match(/.{1,3}/g)!) {
      clock.now += 500;
      calls.line(piece(letters));
      expect(text()).not.toContain("sk-");
    }
    expect(text()).toBe(`the key ${StreamRedactor.REDACTED} is mine`);
  });

  it("stops at its cap", () => {
    const { clock, calls, text } = setup();
    calls.line(start());
    for (let i = 0; i < 10; i += 1) {
      clock.now += 500;
      calls.line(piece("x".repeat(64 * 1024)));
    }
    expect(text().length).toBe(WriteCallStream.MAX_CHARS);
  });
});
