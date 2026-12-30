import {
  LiveJson,
  type TraceLoreCard,
  TraceStepCards,
} from "@lore/core/schemas";
import { Alepha } from "alepha";
import { describe, expect, it } from "vitest";

import {
  ChatStreamParser,
  type TurnStreamState,
} from "../src/api/services/ChatStreamParser.ts";
import { CredentialMask } from "../src/api/services/CredentialMask.ts";

const TOOL = "mcp__lore__quest_create";
const INPUT = {
  project: 1,
  title: "The sidebar's glow follows the icon",
  description:
    "## What is wrong\n\nThe glow takes the colour of the slug. It should follow the **icon** (see [[#Q12]]).",
  area: "lore/ui",
  priority: "medium",
  size: 2,
  objectives: [
    { title: "The glow takes the icon's colour", completed: false },
    { title: "Without an icon, nothing changes", completed: false },
  ],
};

const emptyState = (): TurnStreamState => ({
  text: "",
  baseText: "",
  assistantFallback: "",
  sawStreamDelta: false,
  tools: [],
  lastTextFlushedAt: 0,
});

const start = (name = TOOL, index = 1) => ({
  type: "stream_event",
  event: {
    type: "content_block_start",
    index,
    content_block: { type: "tool_use", id: "tu_1", name, input: {} },
  },
});

const delta = (partial_json: string, index = 1) => ({
  type: "stream_event",
  event: {
    type: "content_block_delta",
    index,
    delta: { type: "input_json_delta", partial_json },
  },
});

const call = (input: object, name = TOOL) => ({
  type: "assistant",
  message: { content: [{ type: "tool_use", id: "tu_1", name, input }] },
});

const answer = (content: string, is_error = false) => ({
  type: "user",
  message: {
    content: [{ type: "tool_result", tool_use_id: "tu_1", content, is_error }],
  },
});

const setup = (state = emptyState()) => {
  const parser = Alepha.create().inject(ChatStreamParser);
  const read = (...lines: unknown[]) =>
    parser.parseTurnLines(
      "claude",
      lines.map((value) => {
        const line = JSON.stringify(value);
        return { line, bytes: Buffer.byteLength(`${line}\n`, "utf8") };
      }),
      state,
    );
  const card = (withCards: boolean | "lore" = "lore") =>
    parser.toStoredTools(state.tools, withCards)[0]?.card as
      | TraceLoreCard
      | undefined;
  return { parser, state, read, card };
};

/**
 * The input's JSON up to the end of `text`.
 */
const upTo = (text: string, input: object = INPUT) => {
  const json = JSON.stringify(input);
  return json.slice(0, json.indexOf(text) + text.length);
};

describe("LiveJson (#Q6590)", () => {
  it("reads every start of an object, and only grows", () => {
    const value = {
      a: 'say "hi" \\ \n é \u2028 😀',
      n: -12.5e3,
      list: [{ t: "x", ok: true }, null, 3],
      z: {},
    };
    const json = JSON.stringify(value);
    let longest = 0;
    for (let end = 0; end <= json.length; end += 1) {
      const read = LiveJson.read(json.slice(0, end)).value;
      const a = (read.a as string | undefined) ?? "";
      expect(value.a.startsWith(a)).toBe(true);
      expect(a.length).toBeGreaterThanOrEqual(longest);
      longest = a.length;
      expect([undefined, value.n]).toContain(read.n);
    }
    expect(LiveJson.read(json)).toEqual({ value });
  });

  it("reads escapes written as codes, a half one left out", () => {
    expect(LiveJson.read('{"a":"\\ud83d\\ude00 \\u00e9"}').value.a).toBe(
      "😀 é",
    );
    expect(LiveJson.read('{"a":"x\\ud83d').value.a).toBe("x");
    expect(LiveJson.read('{"a":"x\\u00').value.a).toBe("x");
    expect(LiveJson.read('{"a":"x\\').value.a).toBe("x");
  });

  it("names the key being written", () => {
    expect(LiveJson.read('{"ti').key).toBeUndefined();
    expect(LiveJson.read('{"title":').key).toBe("title");
    expect(LiveJson.read('{"title":"a').key).toBe("title");
    expect(LiveJson.read('{"title":"a","list":[{"title":"b').key).toBe("list");
    expect(LiveJson.read('{"title":"a"').key).toBeUndefined();
  });

  it("reads nothing from what is not an object", () => {
    expect(LiveJson.read("")).toEqual({ value: {} });
    expect(LiveJson.read("[1")).toEqual({ value: {} });
    expect(LiveJson.read('{"a" 1}').value).toEqual({});
  });
});

describe("a Lore call while the agent writes it (#Q6590)", () => {
  it("shows the title, then the text, then the objectives as they come", () => {
    const { read, card } = setup();
    expect(read(start())).toMatchObject({
      toolChanged: true,
      writingChanged: true,
    });
    expect(card()).toMatchObject({
      tool: "quest_create",
      writing: { at: "fields" },
    });

    const title = upTo("The sidebar's");
    expect(read(delta(title))).toMatchObject({
      toolChanged: false,
      textChanged: false,
      writingChanged: true,
    });
    expect(card()).toMatchObject({
      title: "The sidebar's",
      writing: { at: "title" },
    });

    const text = upTo("The glow takes the colour");
    read(delta(text.slice(title.length)));
    const written = "## What is wrong\n\nThe glow takes the colour";
    expect(card()?.writing).toEqual({
      at: "text",
      tail: written,
      length: written.length,
    });

    const objectives = upTo("Without an");
    read(delta(objectives.slice(text.length)));
    expect(card()).toMatchObject({
      objectives: ["The glow takes the icon's colour", "Without an"],
      writing: { at: "objectives" },
    });
  });

  it("settles as the quest that was filed", () => {
    const { read, card } = setup();
    read(start(), delta(upTo("The sidebar's")), call(INPUT));
    expect(card()?.writing).toBeUndefined();
    read(answer(JSON.stringify({ id: 9, shortId: 12, status: "todo" })));
    expect(card()).toEqual({
      type: "lore",
      tool: "quest_create",
      entity: "quest",
      created: true,
      number: 12,
      project: 1,
      title: INPUT.title,
      status: "todo",
      area: "lore/ui",
      priority: "medium",
      size: 2,
      excerpt:
        "The glow takes the colour of the slug. It should follow the icon (see #Q12).",
      objectives: [
        "The glow takes the icon's colour",
        "Without an icon, nothing changes",
      ],
    });
  });

  it("carries the end of a long text and its whole length", () => {
    const { read, card } = setup();
    const description = "word ".repeat(2000).trim();
    read(start(), delta(JSON.stringify({ description })));
    expect(card()?.writing?.length).toBe(description.length);
    expect(card()?.writing?.tail).toBe(
      description.slice(-TraceStepCards.WRITING_TAIL),
    );
  });

  it("reads no other call, nor another block of the message", () => {
    const { read, card } = setup();
    expect(
      read(start("mcp__lore__quest_get"), delta('{"shortId":1')).writingChanged,
    ).toBe(false);
    expect(card()).toBeUndefined();
    const other = setup();
    other.read(start());
    expect(other.read(delta('{"title":"x', 2)).writingChanged).toBe(false);
  });

  it("leaves nothing being written once the turn is cut", () => {
    const { parser, state, read, card } = setup();
    read(start(), delta(upTo("The sidebar's")));
    parser.endRunning(state, "failed", 0);
    expect(card()?.title).toBe("The sidebar's");
    expect(card()?.writing).toBeUndefined();
  });

  it("hides a credential, one cut in the middle included", () => {
    const secret = "sk_live_0123456789abcdef";
    const { read, card } = setup({
      ...emptyState(),
      mask: new CredentialMask([secret]),
    });
    read(
      start(),
      delta(`{"title":"T","description":"the key is sk_live_01234`),
    );
    expect(JSON.stringify(card())).not.toContain("sk_live_");
    read(delta(`56789abcdef and more`));
    expect(card()?.writing?.tail).toBe(
      `the key is ${CredentialMask.HIDDEN} and more`,
    );
  });

  it("keeps only the Lore cards of a personal conversation, and none of a room", () => {
    const { read, card } = setup();
    read(start(), call(INPUT));
    expect(card("lore")).toBeDefined();
    expect(card(false)).toBeUndefined();
    const bash = setup();
    bash.read(call({ command: "ls" }, "Bash"));
    expect(bash.card("lore")).toBeUndefined();
    expect(bash.card(true)).toBeDefined();
  });
});

describe("what an update changed (#Q6590)", () => {
  const TOOL_UPDATE = "mcp__lore__quest_update";

  it("names the fields being written, with their new value", () => {
    const { read, card } = setup();
    read(
      start(TOOL_UPDATE),
      delta('{"project":1,"shortId":12,"priority":"medium","description":"Lo'),
    );
    expect(card()).toMatchObject({
      number: 12,
      changes: [{ field: "priority", to: "medium" }, { field: "description" }],
      writing: { at: "text", tail: "Lo", length: 2 },
    });
  });

  it("takes what the answer says it changed", () => {
    const { read, card } = setup();
    read(
      call({ shortId: 12, priority: "medium" }, TOOL_UPDATE),
      answer(
        JSON.stringify({
          shortId: 12,
          title: "T",
          changes: [
            { field: "priority", from: "low", to: "medium" },
            { field: "description", added: 3, removed: 1 },
          ],
        }),
      ),
    );
    expect(card()?.changes).toEqual([
      { field: "priority", from: "low", to: "medium" },
      { field: "description", added: 3, removed: 1 },
    ]);
  });

  it("keeps why Lore refused, and no change", () => {
    const { read, card } = setup();
    read(
      call({ shortId: 12, priority: "medium" }, TOOL_UPDATE),
      answer("You cannot edit this quest.", true),
    );
    expect(card()?.error).toBe("You cannot edit this quest.");
    expect(card()?.changes).toBeUndefined();
  });
});
