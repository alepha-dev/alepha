import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { Alepha } from "alepha";
import { describe, it } from "vitest";

import { ChatStreamParser, type TurnStreamState } from "../src/api/index.ts";

const fixture = join(
  dirname(fileURLToPath(import.meta.url)),
  "../../core/test/fixtures/agent-logs/copilot-acp-connectors.jsonl",
);

const parseReply = (
  parser: ChatStreamParser,
  agentCli: string,
  log: string,
) => {
  const state: TurnStreamState = {
    text: "",
    baseText: "",
    assistantFallback: "",
    sawStreamDelta: false,
    tools: [],
    lastTextFlushedAt: 0,
  };
  const lines = log
    .split("\n")
    .filter(Boolean)
    .map((line) => ({ line, bytes: Buffer.byteLength(line) + 1 }));
  const out = parser.parseTurnLines(agentCli, lines, state);
  return { text: state.text, finished: out.finished, failed: out.failed };
};

describe("chat turns on an ACP agent", () => {
  it("leaves Copilot's Connectors warning out of the reply (#Q5188)", ({
    expect,
  }) => {
    const parser = Alepha.create().inject(ChatStreamParser);
    const out = parseReply(parser, "copilot", readFileSync(fixture, "utf8"));
    expect(out.text).toBe("Quest 402 is now landing.");
    expect(out.finished).toBe(true);
    expect(out.failed).toBeFalsy();
  });
});
