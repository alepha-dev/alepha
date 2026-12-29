import {
  type TraceEditCard,
  type TraceGitCard,
  type TraceLoreCard,
  type TraceRun,
  type TraceShellCard,
  TraceStepCards,
  type TraceTodoCard,
} from "@lore/core/schemas";
import { Alepha } from "alepha";
import { describe, expect, it } from "vitest";

import {
  ChatStreamParser,
  type TurnStreamState,
} from "../src/api/services/ChatStreamParser.ts";

const toEntries = (lines: unknown[]) =>
  lines.map((value) => {
    const line = JSON.stringify(value);
    return { line, bytes: Buffer.byteLength(`${line}\n`, "utf8") };
  });

const emptyState = (): TurnStreamState => ({
  text: "",
  baseText: "",
  assistantFallback: "",
  sawStreamDelta: false,
  tools: [],
  lastTextFlushedAt: 0,
});

const call = (id: string, name: string, input: Record<string, unknown>) => ({
  type: "assistant",
  message: { content: [{ type: "tool_use", id, name, input }] },
});

const result = (id: string, content: unknown, isError = false) => ({
  type: "user",
  message: {
    content: [
      {
        type: "tool_result",
        tool_use_id: id,
        content,
        ...(isError ? { is_error: true } : {}),
      },
    ],
  },
});

/**
 * Runs Claude Code `stream-json` lines through the parser and returns the
 * stored steps, as `agentRun.tools` keeps them.
 */
const parse = (lines: unknown[], agentCli = "claude") => {
  const parser = Alepha.create().inject(ChatStreamParser);
  const state = emptyState();
  parser.parseTurnLines(agentCli, toEntries(lines), state);
  return { state, stored: parser.toStoredTools(state.tools, true) };
};

describe("TraceStepCards (#Q5774)", () => {
  describe("edit", () => {
    it("builds an Edit card with its hunk and line counts", () => {
      const { stored } = parse([
        call("tu_1", "Edit", {
          replace_all: false,
          file_path: "/w/src/ping.ts",
          old_string: "const a = 1;\nconst b = 2;\n",
          new_string: "const a = 1;\nconst b = 3;\nconst c = 4;\n",
        }),
        result(
          "tu_1",
          "The file /w/src/ping.ts has been updated successfully.",
        ),
      ]);
      expect(stored[0]!.card).toEqual({
        type: "edit",
        path: "/w/src/ping.ts",
        hunks: [
          {
            old: "const a = 1;\nconst b = 2;\n",
            new: "const a = 1;\nconst b = 3;\nconst c = 4;\n",
          },
        ],
        added: 2,
        removed: 1,
        edits: 1,
      });
    });

    it("stores an edit's path relative to the checkout Claude Code started in (#Q5766)", () => {
      const { stored } = parse([
        { type: "system", subtype: "init", cwd: "/work/acme", model: "m" },
        call("tu_1", "Edit", {
          file_path: "/work/acme/lore/src/ping.ts",
          old_string: "a",
          new_string: "b",
        }),
        call("tu_2", "Edit", {
          file_path: "/tmp/scratch.ts",
          old_string: "a",
          new_string: "b",
        }),
      ]);
      expect((stored[0]!.card as TraceEditCard).path).toBe("lore/src/ping.ts");
      expect((stored[1]!.card as TraceEditCard).path).toBe("/tmp/scratch.ts");
    });

    it("builds a MultiEdit card with one hunk per edit", () => {
      const { stored } = parse([
        call("tu_1", "MultiEdit", {
          file_path: "src/a.ts",
          edits: [
            { old_string: "x", new_string: "y" },
            { old_string: "foo\nbar", new_string: "foo" },
          ],
        }),
        result("tu_1", "Applied 2 edits to src/a.ts"),
      ]);
      const card = stored[0]!.card as TraceEditCard;
      expect(card.hunks).toHaveLength(2);
      expect(card.edits).toBe(2);
      expect(card.added).toBe(1);
      expect(card.removed).toBe(2);
    });

    it("marks a Write that created its file, and one that rewrote it", () => {
      const created = parse([
        call("tu_1", "Write", {
          file_path: "src/new.ts",
          content: "export const x = 1;\nexport const y = 2;\n",
        }),
        result(
          "tu_1",
          "File created successfully at: src/new.ts (file state is current in your context — no need to Read it back)",
        ),
      ]).stored[0]!.card as TraceEditCard;
      expect(created.created).toBe(true);
      expect(created.rewritten).toBeUndefined();
      expect(created.added).toBe(2);
      expect(created.hunks[0]).toEqual({
        old: "",
        new: "export const x = 1;\nexport const y = 2;\n",
      });

      const rewritten = parse([
        call("tu_1", "Write", { file_path: "src/old.ts", content: "a\n" }),
        result("tu_1", "The file src/old.ts has been updated successfully."),
      ]).stored[0]!.card as TraceEditCard;
      expect(rewritten.rewritten).toBe(true);
      expect(rewritten.created).toBeUndefined();
    });

    it("cuts an edit's text past 4 KB and keeps its full counts", () => {
      const big = Array.from({ length: 800 }, (_, i) => `line ${i}`).join("\n");
      const card = parse([
        call("tu_1", "Write", { file_path: "big.txt", content: big }),
        result("tu_1", "File created successfully at: big.txt"),
      ]).stored[0]!.card as TraceEditCard;
      expect(card.truncated).toBe(true);
      expect(card.added).toBe(800);
      expect(TraceStepCards.bytes(card.hunks[0]!.new)).toBeLessThanOrEqual(
        TraceStepCards.EDIT_TEXT_MAX,
      );
      expect(card.hunks[0]!.new.endsWith("\n")).toBe(true);
    });
  });

  describe("shell", () => {
    it("builds a passed Bash card with exit 0 and the output's tail", () => {
      const output = Array.from({ length: 12 }, (_, i) => `out ${i}`).join(
        "\n",
      );
      const card = parse([
        call("tu_1", "Bash", { command: "bun run lint", description: "Lint" }),
        result("tu_1", output),
      ]).stored[0]!.card as TraceShellCard;
      expect(card).toEqual({
        type: "shell",
        command: "bun run lint",
        exitCode: 0,
        outputTail: [
          "out 4",
          "out 5",
          "out 6",
          "out 7",
          "out 8",
          "out 9",
          "out 10",
          "out 11",
        ],
        outputLines: 12,
      });
    });

    it("reads a failed Bash call's exit code from its result", () => {
      const card = parse([
        call("tu_1", "Bash", { command: "yarn typecheck" }),
        result(
          "tu_1",
          "Exit code 2\nsrc/a.ts(3,1): error TS2304: Cannot find name 'x'.",
          true,
        ),
      ]).stored[0]!.card as TraceShellCard;
      expect(card.exitCode).toBe(2);
      expect(card.outputTail).toEqual([
        "src/a.ts(3,1): error TS2304: Cannot find name 'x'.",
      ]);
      expect(card.outputLines).toBe(1);
    });

    it("leaves the exit code unknown on a refused call", () => {
      const card = parse([
        call("tu_1", "Bash", { command: "sleep 120; ls" }),
        result(
          "tu_1",
          "<tool_use_error>Blocked: sleep 120 followed by: ls.</tool_use_error>",
          true,
        ),
      ]).stored[0]!.card as TraceShellCard;
      expect(card.exitCode).toBeUndefined();
      expect(card.outputLines).toBe(1);
    });

    it("carries the command of a running call, with no output yet", () => {
      const { stored } = parse([call("tu_1", "Bash", { command: "yarn v" })]);
      expect(stored[0]!.state).toBe("running");
      expect(stored[0]!.card).toEqual({
        type: "shell",
        command: "yarn v",
        outputTail: [],
        outputLines: 0,
      });
    });
  });

  describe("git", () => {
    it("reads a commit's branch, SHA and message, and a push's ref", () => {
      const card = parse([
        call("tu_1", "Bash", {
          command:
            'git add src/ping.ts && git commit -m "feat: add GET /api/ping (#Q6)" && git push origin q/6',
        }),
        result(
          "tu_1",
          "[q/6 3f9c2a1] feat: add GET /api/ping (#Q6)\n 2 files changed, 58 insertions(+), 1 deletion(-)\nTo github.com:acme/app.git\n   1a2b3c4..3f9c2a1  q/6 -> q/6",
        ),
      ]).stored[0]!.card as TraceGitCard;
      expect(card).toMatchObject({
        type: "git",
        commits: [{ sha: "3f9c2a1", message: "feat: add GET /api/ping (#Q6)" }],
        branch: "q/6",
        remote: "github.com:acme/app.git",
        remoteRef: "q/6",
        pushed: true,
        exitCode: 0,
      });
    });

    it("reads a quiet commit's message from its command and a new branch", () => {
      const card = parse([
        call("tu_1", "Bash", {
          command:
            "git commit -q -m 'fix: x (#Q7)' && git push -u origin HEAD:e/245",
        }),
        result(
          "tu_1",
          "remote: \nTo github.com:acme/app.git\n * [new branch]      HEAD -> e/245",
        ),
      ]).stored[0]!.card as TraceGitCard;
      expect(card.commits).toEqual([{ message: "fix: x (#Q7)" }]);
      expect(card.branch).toBe("e/245");
      expect(card.pushed).toBe(true);
    });

    it("takes the branch from the command when a quiet push printed nothing", () => {
      const card = parse([
        call("tu_1", "Bash", {
          command: "git push -q --force-with-lease origin e/245 2>&1 | tail -1",
        }),
        result("tu_1", ""),
      ]).stored[0]!.card as TraceGitCard;
      expect(card.branch).toBe("e/245");
      expect(card.commits).toEqual([]);
      expect(card.pushed).toBe(true);
    });

    it("does not count a failed push as pushed", () => {
      const card = parse([
        call("tu_1", "Bash", { command: "git push" }),
        result(
          "tu_1",
          "Exit code 1\n ! [rejected]        e/245 -> e/245 (fetch first)",
          true,
        ),
      ]).stored[0]!.card as TraceGitCard;
      expect(card.pushed).toBe(false);
      expect(card.exitCode).toBe(1);
    });
  });

  describe("todo", () => {
    it("keeps TodoWrite's full list", () => {
      const card = parse([
        call("tu_1", "TodoWrite", {
          todos: [
            {
              content: "Add the route",
              status: "completed",
              activeForm: "Adding the route",
            },
            {
              content: "Write the spec",
              status: "in_progress",
              activeForm: "Writing the spec",
            },
            { content: "Run yarn v", status: "pending" },
          ],
        }),
        result("tu_1", "Todos have been modified successfully."),
      ]).stored[0]!.card as TraceTodoCard;
      expect(card.todos).toEqual([
        {
          content: "Add the route",
          status: "completed",
          activeForm: "Adding the route",
        },
        {
          content: "Write the spec",
          status: "in_progress",
          activeForm: "Writing the spec",
        },
        { content: "Run yarn v", status: "pending" },
      ]);
    });

    it("keeps one change of the TaskCreate / TaskUpdate family", () => {
      const created = parse([
        call("tu_1", "TaskCreate", {
          subject: "Add the route",
          activeForm: "Adding the route",
        }),
        result("tu_1", "Task #3 created successfully: Add the route"),
      ]).stored[0]!.card as TraceTodoCard;
      expect(created.task).toEqual({
        id: "3",
        content: "Add the route",
        activeForm: "Adding the route",
        status: "pending",
      });
      const updated = parse([
        call("tu_1", "TaskUpdate", { taskId: "3", status: "completed" }),
        result("tu_1", "Updated task #3 status"),
      ]).stored[0]!.card as TraceTodoCard;
      expect(updated.task).toEqual({ id: "3", status: "completed" });
    });
  });

  describe("lore", () => {
    it("builds a quest status card from quest_complete", () => {
      const { stored } = parse([
        call("tu_1", "mcp__lore__quest_complete", {
          project_name: "Acme",
          shortId: 6,
          message: "Shipped.",
        }),
        result("tu_1", [
          {
            type: "text",
            text: '{"id":81,"shortId":6,"title":"Add GET /api/ping","completedAt":"2026-12-06T18:34:32.947Z","status":"landing"}',
          },
        ]),
      ]);
      expect(stored[0]!.name).toBe("quest_complete");
      expect(stored[0]!.card).toEqual({
        type: "lore",
        tool: "quest_complete",
        entity: "quest",
        number: 6,
        title: "Add GET /api/ping",
        status: "landing",
      });
    });

    it("reads landing from a quest_complete that answers landing: true (#Q5769)", () => {
      const card = parse([
        call("tu_1", "mcp__lore__quest_complete", { shortId: 6 }),
        result(
          "tu_1",
          '{"id":81,"shortId":6,"title":"Add GET /api/ping","completedAt":"2026-12-20T19:15:05.952Z","landing":true}',
        ),
      ]).stored[0]!.card as TraceLoreCard;
      expect(card.status).toBe("landing");
    });

    it("builds a quest created card with its tags", () => {
      const card = parse([
        call("tu_1", "mcp__lore__quest_create", {
          project_name: "Acme",
          title: "Decide the ping cache",
          tags: ["Needs-Answer", "feat"],
        }),
        result(
          "tu_1",
          '{"id":82,"shortId":7,"title":"Decide the ping cache","status":"todo"}',
        ),
      ]).stored[0]!.card as TraceLoreCard;
      expect(card).toMatchObject({
        entity: "quest",
        number: 7,
        created: true,
        status: "todo",
        tags: ["needs-answer", "feat"],
      });
    });

    it("builds an objective card with its text and the quest's counts", () => {
      const card = parse([
        call("tu_1", "mcp__lore__quest_objective_set", {
          project_name: "Acme",
          shortId: 6,
          objectiveId: 1,
          completed: true,
        }),
        result(
          "tu_1",
          '{"id":81,"shortId":6,"objectives":[{"id":0,"title":"Route","completed":true},{"id":1,"title":"Spec","completed":true}]}',
        ),
      ]).stored[0]!.card as TraceLoreCard;
      expect(card).toMatchObject({
        tool: "quest_objective_set",
        number: 6,
        objective: { id: 1, title: "Spec", completed: true },
        objectivesDone: 2,
        objectivesTotal: 2,
      });
    });

    it("builds a folio card, and none for a Lore read", () => {
      const folio = parse([
        call("tu_1", "mcp__lore__folio_update", {
          project_name: "Acme",
          shortId: 3,
          content: "x",
        }),
        result(
          "tu_1",
          '{"id":"01a2","shortId":3,"title":"Ping design","content":"x"}',
        ),
      ]).stored[0]!.card as TraceLoreCard;
      expect(folio).toMatchObject({ entity: "folio", number: 3 });
      expect(folio.created).toBeUndefined();

      const read = parse([
        call("tu_1", "mcp__lore__quest_get", { shortId: 6 }),
        result("tu_1", '{"shortId":6}'),
      ]).stored[0]!;
      expect(read.card).toBeUndefined();
    });
  });

  it("keeps cards only for a Job session: a chat stores none", () => {
    const parser = Alepha.create().inject(ChatStreamParser);
    const state = emptyState();
    parser.parseTurnLines(
      "claude",
      toEntries([call("tu_1", "Bash", { command: "ls" }), result("tu_1", "a")]),
      state,
    );
    expect(parser.toStoredTools(state.tools)[0]!.card).toBeUndefined();
    expect(parser.toStoredTools(state.tools, true)[0]!.card).toBeDefined();
  });

  it("reads which card each card_show call stored from its result, whatever order they end in (#Q5914)", () => {
    const shown = (index: number) =>
      JSON.stringify({ shown: true, index, message: "Card shown." });
    const { stored } = parse([
      call("tu_1", "mcp__lore__card_show", { v: 1 }),
      call("tu_2", "mcp__lore__card_show", { v: 1 }),
      call("tu_3", "mcp__lore__quest_get", { shortId: 6 }),
      call("tu_4", "mcp__lore__card_show", { v: 1 }),
      result("tu_2", [{ type: "text", text: shown(0) }]),
      result("tu_1", [{ type: "text", text: shown(1) }]),
      result("tu_3", '{"index":7}'),
      result("tu_4", "blocks: refused", true),
    ]);
    expect(stored.map((step) => step.cardIndex)).toEqual([
      1,
      0,
      undefined,
      undefined,
    ]);

    const acp = parse(
      [
        {
          method: "session/update",
          params: {
            update: {
              sessionUpdate: "tool_call",
              toolCallId: "c1",
              title: "card_show",
              status: "completed",
              rawOutput: { content: [{ type: "text", text: shown(2) }] },
            },
          },
        },
      ],
      "copilot",
    );
    expect(acp.stored[0]!.cardIndex).toBe(2);
  });

  it("replaces a half-read last text by the final reply after a restart, and keeps the narration before it (#Q5914)", () => {
    const parser = Alepha.create().inject(ChatStreamParser);
    const state: TurnStreamState = {
      ...emptyState(),
      keepNarration: true,
      restored: true,
      sawStreamDelta: true,
      text: "Looking.\n\nAll goo",
      tools: [{ id: "tu_1", name: "quest_get", state: "done", at: 8 }],
    };
    parser.parseTurnLines(
      "claude",
      toEntries([
        {
          type: "assistant",
          message: { content: [{ type: "text", text: "All good here." }] },
        },
        { type: "result", subtype: "success", result: "All good here." },
      ]),
      state,
    );
    expect(state.text).toBe("Looking.\n\nAll good here.");
  });

  it("gives no card to an ACP harness's steps", () => {
    const parser = Alepha.create().inject(ChatStreamParser);
    const state = emptyState();
    parser.parseTurnLines(
      "copilot",
      toEntries([
        {
          method: "session/update",
          params: {
            update: {
              sessionUpdate: "tool_call",
              toolCallId: "c1",
              title: "bash",
              kind: "execute",
              status: "completed",
              rawInput: { command: "ls" },
              rawOutput: "a\nb",
            },
          },
        },
      ]),
      state,
    );
    expect(state.tools[0]!.kind).toBe("shell");
    expect(state.tools[0]!.card).toBeUndefined();
  });

  describe("budget", () => {
    it("cuts edit hunks first, largest first, keeping path and counts", () => {
      const text = (n: number) => "x".repeat(n);
      const steps = [
        {
          name: "Edit",
          card: {
            type: "edit" as const,
            path: "a.ts",
            hunks: [{ old: "", new: text(3000) }],
            added: 1,
            removed: 0,
            edits: 1,
          },
        },
        {
          name: "Edit",
          card: {
            type: "edit" as const,
            path: "b.ts",
            hunks: [{ old: "", new: text(4000) }],
            added: 1,
            removed: 0,
            edits: 1,
          },
        },
        {
          name: "Bash",
          card: {
            type: "shell" as const,
            command: "ls",
            exitCode: 0,
            outputTail: [],
            outputLines: 0,
          },
        },
      ];
      const kept = TraceStepCards.applyBudget(steps, 5000);
      expect(kept[1]!.card).toMatchObject({
        path: "b.ts",
        hunks: [],
        added: 1,
        truncated: true,
      });
      expect((kept[0]!.card as TraceEditCard).hunks[0]!.new).toHaveLength(3000);
      expect(kept[2]!.card).toBeDefined();
    });

    it("drops the TodoWrite lists a later one replaced before anything else", () => {
      const list = (n: number) => ({
        name: "TodoWrite",
        card: {
          type: "todo" as const,
          todos: Array.from({ length: n }, (_, i) => ({
            content: `step ${i} ${"z".repeat(100)}`,
            status: "pending",
          })),
        },
      });
      const shell = {
        name: "Bash",
        card: {
          type: "shell" as const,
          command: "yarn test",
          exitCode: 0,
          outputTail: ["ok"],
          outputLines: 1,
        },
      };
      const kept = TraceStepCards.applyBudget(
        [list(20), list(20), shell, list(20)],
        3000,
      );
      expect(kept[0]!.card).toBeUndefined();
      expect(kept[1]!.card).toBeUndefined();
      expect(kept[2]!.card).toBeDefined();
      expect(kept[3]!.card).toBeDefined();
    });

    it("drops the card of the step that overflows and every later one", () => {
      const step = (command: string) => ({
        name: "Bash",
        kind: "shell",
        target: command,
        card: {
          type: "shell" as const,
          command,
          exitCode: 0,
          outputTail: ["y".repeat(300)],
          outputLines: 1,
        },
      });
      const steps = Array.from({ length: 10 }, (_, i) => step(`cmd ${i}`));
      const kept = TraceStepCards.applyBudget(steps, 1000);
      const withCard = kept.filter((it) => it.card !== undefined).length;
      expect(withCard).toBeGreaterThan(0);
      expect(withCard).toBeLessThan(10);
      expect(kept[9]!.card).toBeUndefined();
      expect(kept[9]!.kind).toBe("shell");
      expect(kept[9]!.target).toBe("cmd 9");
    });

    it("keeps the card of a command's live progress before any other (#Q6543)", () => {
      const shell = (command: string, run?: TraceRun) => ({
        name: "Bash",
        card: {
          type: "shell" as const,
          command,
          outputTail: ["y".repeat(300)],
          outputLines: 1,
          ...(run ? { run } : {}),
        },
      });
      const check = (state: "running" | "failed"): TraceRun => ({
        checks: [
          {
            run: "v1",
            command: "alepha verify",
            state,
            startedAt: "2026-12-29T22:48:39.000Z",
            steps: [{ name: "lint", state, output: ["z".repeat(100)] }],
          },
        ],
      });
      const steps = [
        ...Array.from({ length: 9 }, (_, i) => shell(`cmd ${i}`)),
        shell("yarn v", check("failed")),
        shell("yarn v", check("running")),
      ];
      const kept = TraceStepCards.applyBudget(steps, 2500);
      expect(kept[8]!.card).toBeUndefined();
      const outputOf = (index: number) =>
        kept[index]!.card?.run?.checks?.[0]?.steps[0]?.output;
      expect(kept[9]!.card?.run).toBeDefined();
      expect(outputOf(9)).toBeUndefined();
      expect(outputOf(10)).toEqual(["z".repeat(100)]);
    });

    it("keeps a message's stored cards under 64 KB", () => {
      const lines: unknown[] = [];
      for (let i = 0; i < 40; i += 1) {
        lines.push(
          call(`tu_${i}`, "Write", {
            file_path: `f${i}.ts`,
            content: "z\n".repeat(3000),
          }),
          result(`tu_${i}`, `File created successfully at: f${i}.ts`),
        );
      }
      const { stored } = parse(lines);
      const bytes = stored.reduce(
        (sum, it) =>
          sum + (it.card ? TraceStepCards.bytes(JSON.stringify(it.card)) : 0),
        0,
      );
      expect(bytes).toBeLessThanOrEqual(TraceStepCards.MESSAGE_BUDGET);
      expect(stored.every((it) => it.card !== undefined)).toBe(true);
      expect(
        stored.filter((it) => (it.card as TraceEditCard).truncated).length,
      ).toBeGreaterThan(0);
    });
  });
});
