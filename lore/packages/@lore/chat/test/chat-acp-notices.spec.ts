import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { afterAll, beforeAll, describe, it } from "vitest";

import { ChatHostSessions } from "../src/api/index.ts";
import { ChatTestKit } from "./chatTestKit.ts";

const fixture = join(
  dirname(fileURLToPath(import.meta.url)),
  "../../core/test/fixtures/agent-logs/copilot-acp-connectors.jsonl",
);

/** Reaches the line parser a chat turn streams through. */
class TurnParser extends ChatHostSessions {
  public static reply(
    sessions: ChatHostSessions,
    agentCli: string,
    log: string,
  ) {
    return TurnParser.prototype.replyOf.call(sessions, agentCli, log);
  }

  protected replyOf(agentCli: string, log: string) {
    const state = {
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
    const out = this.parseTurnLines(agentCli, lines, state);
    return { text: state.text, finished: out.finished, failed: out.failed };
  }
}

describe("chat turns on an ACP agent", () => {
  let kit: ChatTestKit;

  beforeAll(async () => {
    kit = await ChatTestKit.boot();
  });

  afterAll(async () => {
    await kit?.stop();
  });

  it("leaves Copilot's Connectors warning out of the reply (#Q5188)", ({
    expect,
  }) => {
    const out = TurnParser.reply(
      kit.alepha.inject(ChatHostSessions),
      "copilot",
      readFileSync(fixture, "utf8"),
    );
    expect(out.text).toBe("Quest 402 is now landing.");
    expect(out.finished).toBe(true);
    expect(out.failed).toBeFalsy();
  });
});
