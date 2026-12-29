import { describe, expect, it } from "bun:test";
import {
  chmod,
  mkdtemp,
  mkdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Alepha } from "alepha";

import { ConfigStore } from "../src/config/ConfigStore.ts";
import { AGENT_ADAPTERS, claudeMcpConfig } from "../src/helpers/adapters.ts";
import {
  claudeSettingsOverride,
  copilotProviderOverride,
  parseAgyModels,
  parseAgyUsage,
  parseCodexModels,
  parseCodexQuota,
  parseCodexStatus,
} from "../src/helpers/hostChecks.ts";
import { laneOf, parseJobSpec } from "../src/helpers/jobSpec.ts";
import { stripAccountEmail } from "../src/helpers/stripAccountEmail.ts";
import { stripImages } from "../src/helpers/stripImages.ts";
import { MachineLink } from "../src/link/MachineLink.ts";
import { AcpClient, ChunkMerger } from "../src/runners/AcpClient.ts";
import { IdleError, IdleGuard, InputCloser } from "../src/runners/JobInput.ts";
import { JobLog } from "../src/runners/JobLog.ts";
import {
  type JobsUser,
  ProcessRunner,
  type RunResult,
} from "../src/runners/ProcessRunner.ts";
import { StreamRedactor } from "../src/runners/redact.ts";
import { AcpResult, ClaudeResult } from "../src/runners/results.ts";
import { RunnersDoctorChecks } from "../src/runners/RunnersDoctorChecks.ts";
import { ToolProbes } from "../src/runners/ToolProbes.ts";
import { WorkspaceLocks } from "../src/runners/WorkspaceLocks.ts";
import { Workspaces } from "../src/runners/Workspaces.ts";

const LORE = "https://lore.example.app";
const agentSpec = (extra: Record<string, unknown> = {}) => ({
  id: "0193a9c2-6c55-7000-8000-0000000000c1",
  kind: "agent",
  agent: "claude",
  project: "acme",
  workspace: "fix-login",
  key: "k".repeat(24),
  mcpUrl: `${LORE}/mcp`,
  prompt: "Fix the login page",
  timeoutSeconds: 600,
  ...extra,
});

describe("the job spec", () => {
  it("accepts an agent job and reads its lane", () => {
    const spec = parseJobSpec(agentSpec(), LORE);
    expect(spec.project).toBe("acme");
    expect(laneOf(spec)).toBe("read");
    const write = parseJobSpec(
      agentSpec({
        source: {
          mode: "write",
          repository: "https://github.com/acme/app",
          branch: "fix/login",
        },
      }),
      LORE,
    );
    expect(laneOf(write)).toBe("write");
  });

  it("accepts a write source on the chat lane, and keeps it off the write one (#Q6476)", () => {
    const spec = {
      lane: "chat",
      session: { id: "0193a9c2-6c55-7000-8000-0000000000e1" },
      source: {
        mode: "write",
        repository: "https://github.com/acme/app",
        branch: "scratch/chat-1",
        resume: true,
        setup: "yarn install",
      },
    };
    expect(laneOf(parseJobSpec(agentSpec(spec), LORE))).toBe("chat");
    expect(() =>
      parseJobSpec(agentSpec({ ...spec, lane: "read" }), LORE),
    ).toThrow(/runs in the write lane/);
    expect(() =>
      parseJobSpec(
        agentSpec({ ...spec, source: { ...spec.source, branch: undefined } }),
        LORE,
      ),
    ).toThrow(/names its branch/);
  });

  it("refuses what this Bay would not run", () => {
    const refuse = (extra: Record<string, unknown>, message: RegExp) =>
      expect(() => parseJobSpec(agentSpec(extra), LORE)).toThrow(message);
    refuse({ argv: ["rm", "-rf"] }, /unknown field "argv"/);
    refuse(
      { mcpUrl: "https://elsewhere.example/mcp" },
      /not on https:\/\/lore.example.app/,
    );
    refuse({ agent: "gemini" }, /unknown agent "gemini"/);
    refuse({ workspace: "../etc" }, /not a directory name/);
    refuse({ timeoutSeconds: 1 }, /outside 10/);
    refuse(
      { source: { mode: "write", repository: "https://github.com/acme/app" } },
      /names its branch/,
    );
    refuse(
      { source: { mode: "read", repository: "/srv/repo.git" } },
      /not a git remote/,
    );
    refuse(
      {
        source: {
          mode: "read",
          repository: "https://gitlab.com/a/b",
          ref: "pull/3/head",
        },
      },
      /not on GitHub/,
    );
    refuse(
      {
        source: {
          mode: "read",
          repository: "https://github.com/acme/app",
          ref: "pull/3/head",
          trust: "pr-author-writes",
        },
      },
      /unknown field "trust"/,
    );
    refuse({ lane: "chat" }, /carries a session/);
    refuse(
      { agentAccount: { env: "ANTHROPIC_AUTH_TOKEN", value: "x".repeat(20) } },
      /not one claude reads/,
    );
    refuse({ model: "Opus Latest" }, /not a model name/);
    expect(() =>
      parseJobSpec(
        { kind: "check", agent: "claude", timeoutSeconds: 30, prompt: "hi" },
        LORE,
      ),
    ).toThrow(/a check carries no/);
  });
});

describe("a job's forge credential", () => {
  const gitlabSource = {
    mode: "write",
    repository: "https://gitlab.example.com/acme/dept/app.git",
    branch: "lore/q12",
  };
  const credential = (extra: Record<string, unknown> = {}) => ({
    token: "glpat-abcdefghijklmnopqrst",
    expiresAt: "2099-01-01T00:00:00Z",
    botName: "project_9_bot",
    botEmail: "project_9_bot@noreply.gitlab.example.com",
    provider: "gitlab",
    host: "gitlab.example.com",
    username: "oauth2",
    ...extra,
  });

  it("takes a GitLab token, with the host and username its helper answers", () => {
    const spec = parseJobSpec(
      agentSpec({ source: gitlabSource, github: credential() }),
      LORE,
    );
    expect(spec.github).toMatchObject({
      provider: "gitlab",
      host: "gitlab.example.com",
      username: "oauth2",
    });
  });

  it("refuses a forge it does not know, or a host, username or token that is not one", () => {
    const refuse = (extra: Record<string, unknown>, message: RegExp) =>
      expect(() =>
        parseJobSpec(
          agentSpec({ source: gitlabSource, github: credential(extra) }),
          LORE,
        ),
      ).toThrow(message);
    refuse({ provider: "bitbucket" }, /not a forge/);
    refuse({ host: "gitlab.example.com/evil" }, /not a host name/);
    refuse({ username: "a b" }, /not a username/);
    refuse({ token: "short" }, /not a token/);
    refuse({ token: "glpat-'$(touch /tmp/x)'aaaaaaaa" }, /not a token/);
    refuse({ botEmail: "nobody" }, /not a name and an address/);
  });

  it("still refuses a GitHub token that is not an installation token", () => {
    expect(() =>
      parseJobSpec(
        agentSpec({
          source: {
            mode: "write",
            repository: "https://github.com/acme/app",
            branch: "fix/login",
          },
          github: {
            token: "glpat-abcdefghijklmnopqrst",
            expiresAt: "2099-01-01T00:00:00Z",
            botName: "lore[bot]",
            botEmail: "1+lore[bot]@users.noreply.github.com",
          },
        }),
        LORE,
      ),
    ).toThrow(/not an installation token/);
  });
});

describe("result readers", () => {
  it("reads Claude's result line and what it cost", () => {
    const reader = new ClaudeResult();
    reader.line('{"type":"assistant","message":{}}');
    reader.line(
      '{"type":"result","is_error":false,"result":"done","num_turns":3,"total_cost_usd":0.5,"usage":{"input_tokens":10,"cache_read_input_tokens":90,"output_tokens":7}}',
    );
    expect(reader.final()).toEqual({ reply: "done", isError: false });
    expect(reader.totals()).toEqual({
      turns: 3,
      costUsd: 0.5,
      inputTokens: 100,
      outputTokens: 7,
      cacheReadTokens: 90,
    });
  });

  it("reads Claude's cache apart and its per-model usage (#Q5135)", () => {
    const reader = new ClaudeResult();
    reader.line(
      JSON.stringify({
        type: "result",
        is_error: false,
        result: "done",
        num_turns: 9,
        total_cost_usd: 1.5,
        usage: {
          input_tokens: 10,
          cache_read_input_tokens: 1000,
          cache_creation_input_tokens: 200,
          output_tokens: 70,
        },
        modelUsage: {
          "claude-opus-4-5-20251101": {
            inputTokens: 8,
            outputTokens: 60,
            cacheReadInputTokens: 1000,
            cacheCreationInputTokens: 200,
            costUSD: 1.4,
            contextWindow: 200000,
          },
          "claude-haiku-4-5-20251001": {
            inputTokens: 2,
            outputTokens: 10,
            cacheReadInputTokens: 0,
            cacheCreationInputTokens: 0,
            costUSD: 0.1,
          },
        },
      }),
    );
    expect(reader.totals()).toEqual({
      turns: 9,
      costUsd: 1.5,
      inputTokens: 1210,
      outputTokens: 70,
      cacheReadTokens: 1000,
      cacheWriteTokens: 200,
      models: [
        {
          model: "claude-opus-4-5-20251101",
          inputTokens: 8,
          outputTokens: 60,
          cacheReadTokens: 1000,
          cacheWriteTokens: 200,
          costUsd: 1.4,
        },
        {
          model: "claude-haiku-4-5-20251001",
          inputTokens: 2,
          outputTokens: 10,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
          costUsd: 0.1,
        },
      ],
    });
  });

  it("marks a context overflow and leaves a rate limit as it is", () => {
    expect(ClaudeResult.normalizeContextLimit("Prompt is too long")).toBe(
      "context_limit: Prompt is too long",
    );
    expect(ClaudeResult.normalizeContextLimit("429 rate limit")).toBe(
      "429 rate limit",
    );
  });

  it("reads an ACP agent's last message, and its quota error", () => {
    const reader = new AcpResult();
    const update = (kind: string, text?: string) =>
      reader.line(
        JSON.stringify({
          method: "session/update",
          params: {
            update: { sessionUpdate: kind, content: { type: "text", text } },
          },
        }),
      );
    update("agent_message_chunk", "Looking");
    update("tool_call");
    update("agent_message_chunk", "All ");
    update("agent_message_chunk", "fixed.");
    reader.line(
      JSON.stringify({
        id: 4,
        result: {
          stopReason: "end_turn",
          usage: { inputTokens: 5, outputTokens: 2 },
        },
      }),
    );
    expect(reader.final()).toEqual({ reply: "All fixed.", isError: false });
    expect(reader.totals()).toEqual({ inputTokens: 5, outputTokens: 2 });

    const quota = new AcpResult();
    quota.line(
      JSON.stringify({
        method: "session/update",
        params: {
          update: {
            sessionUpdate: "agent_message_chunk",
            content: { type: "text", text: "Error: 402 quota exceeded" },
          },
        },
      }),
    );
    quota.line(JSON.stringify({ id: 4, result: { stopReason: "end_turn" } }));
    expect(quota.final()).toEqual({
      reply: "quota_exceeded: 402 quota exceeded",
      isError: true,
    });
    expect(
      AcpResult.usageTotals({
        inputTokens: 5,
        cachedReadTokens: 5,
        outputTokens: 1,
        totalTokens: 11,
      }),
    ).toEqual({
      inputTokens: 10,
      outputTokens: 1,
      cacheReadTokens: 5,
    });
  });

  it("marks an Antigravity ACP turn ending on a CLI error banner or error result as failed even with stopReason end_turn and usage (#Q5439)", () => {
    const chunk = (reader: AcpResult, text: string) =>
      reader.line(
        JSON.stringify({
          method: "session/update",
          params: {
            update: {
              sessionUpdate: "agent_message_chunk",
              content: { type: "text", text },
            },
          },
        }),
      );

    // Exact 404 end_turn case after earlier reading tool calls & accumulated usage.
    const notFound = new AcpResult();
    chunk(notFound, "Reading the repository...");
    notFound.line(
      JSON.stringify({
        method: "session/update",
        params: { update: { sessionUpdate: "tool_call" } },
      }),
    );
    chunk(notFound, "⚠ NOT_FOUND (code 404): Requested entity was not found.");
    notFound.line(
      JSON.stringify({
        id: 5,
        result: {
          stopReason: "end_turn",
          usage: { inputTokens: 12000, outputTokens: 350 },
        },
      }),
    );
    expect(notFound.final()).toEqual({
      reply: "⚠ NOT_FOUND (code 404): Requested entity was not found.",
      isError: true,
    });

    // Banner printed on a trailing line after partial prose, with quota code.
    const quota = new AcpResult();
    chunk(
      quota,
      "Working on step 2...\n⚠ RESOURCE_EXHAUSTED (code 429): Quota exceeded.",
    );
    quota.line(JSON.stringify({ id: 6, result: { stopReason: "end_turn" } }));
    expect(quota.final()).toEqual({
      reply: "quota_exceeded: ⚠ RESOURCE_EXHAUSTED (code 429): Quota exceeded.",
      isError: true,
    });

    // Structured error result on the session/prompt response.
    const structured = new AcpResult();
    structured.line(
      JSON.stringify({
        id: 7,
        result: {
          stopReason: "end_turn",
          isError: true,
          error: { message: "Model backend unavailable" },
        },
      }),
    );
    expect(structured.final()).toEqual({
      reply: "Model backend unavailable",
      isError: true,
    });

    // Normal prose mentioning an error code inline must not be flagged.
    const normal = new AcpResult();
    chunk(
      normal,
      "Fixed the bug where `⚠ NOT_FOUND (code 404)` exited 0 and read succeeded.",
    );
    normal.line(JSON.stringify({ id: 8, result: { stopReason: "end_turn" } }));
    expect(normal.final()).toEqual({
      reply:
        "Fixed the bug where `⚠ NOT_FOUND (code 404)` exited 0 and read succeeded.",
      isError: false,
    });
  });
});

describe("ACP notices", () => {
  it("keeps Copilot's Connectors warning out of the reply", () => {
    const reader = new AcpResult();
    const chunk = (text: string, messageId?: string) =>
      reader.line(
        JSON.stringify({
          method: "session/update",
          params: {
            update: {
              sessionUpdate: "agent_message_chunk",
              content: { type: "text", text },
              ...(messageId ? { messageId } : {}),
            },
          },
        }),
      );
    chunk("Done, the quest is landing.", "m1");
    chunk(
      "Warning: Connected Connectors could not be loaded; existing local and self-hosted MCP servers remain available.",
    );
    reader.line(JSON.stringify({ id: 3, result: { stopReason: "end_turn" } }));
    expect(reader.final()).toEqual({
      reply: "Done, the quest is landing.",
      isError: false,
    });
  });

  it("tells a notice from the model's own text", () => {
    const text =
      "Warning: Connected Connectors could not be loaded; existing local and self-hosted MCP servers remain available.";
    expect(AcpResult.notice({ content: { type: "text", text } })).toBe(true);
    expect(
      AcpResult.notice({ content: { type: "text", text }, messageId: "m1" }),
    ).toBe(false);
    expect(
      AcpResult.notice({
        content: { type: "text", text: "Warning: this deletes it." },
      }),
    ).toBe(false);
  });
});

describe("redaction", () => {
  it("redacts a secret split across writes, holding back only a possible start", () => {
    const redactor = new StreamRedactor("s3cr3t-value");
    const out =
      redactor.write("token=s3cr") +
      redactor.write("3t-value\nnext s") +
      redactor.write("ky\n") +
      redactor.flush();
    expect(out).toBe("token=[redacted]\nnext sky\n");
  });
});

describe("the job log", () => {
  it("sends frames from where it stopped, and rewinds after a reconnect", async () => {
    const dir = await mkdtemp(join(tmpdir(), "bay-log-"));
    try {
      const log = new JobLog("0193a9c2-6c55-7000-8000-0000000000c1", dir);
      log.redact("hunter2-secret");
      log.write("stdout", "line one hunter2-secret\n");
      log.endRedaction();
      log.note("prepared");
      const frames: any[] = [];
      expect(log.flush((f) => frames.push(f) > 0, 1)).toBe(false);
      expect(frames.map((f) => [f.stream, f.offset, f.data])).toEqual([
        ["stdout", 0, "line one [redacted]\n"],
        ["stderr", 0, "bay: prepared\n"],
      ]);
      log.write("stdout", "two\n");
      log.flush((f) => frames.push(f) > 0, 2);
      // A new link resends from the oldest recent frame.
      expect(frames.at(-2)).toEqual(
        expect.objectContaining({ stream: "stdout", offset: 0 }),
      );
      // A later process reads what was sent from sent.json.
      const again = new JobLog("0193a9c2-6c55-7000-8000-0000000000c1", dir);
      const later: any[] = [];
      expect(again.flush((f) => later.push(f) > 0, 2)).toBe(false);
      expect(later).toEqual([]);
      expect(await readFile(join(dir, "stdout.log"), "utf8")).toBe(
        "line one [redacted]\ntwo\n",
      );
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("caps the spool and keeps sending the latest part past it", async () => {
    const dir = await mkdtemp(join(tmpdir(), "bay-log-"));
    try {
      const log = new JobLog("0193a9c2-6c55-7000-8000-0000000000c1", dir);
      const big = `${"x".repeat(1023)}\n`.repeat(9 * 1024);
      log.write("stdout", big);
      const frames: any[] = [];
      while (log.flush((f) => frames.push(f) > 0, 1, true));
      expect(frames.find((f) => f.truncated)).toBeDefined();
      const past = frames.filter((f) => f.head !== undefined);
      expect(past.length).toBeGreaterThan(0);
      expect(past[0].head).toBe(JobLog.CAP);
      expect(past.at(-1).offset + past.at(-1).data.length).toBe(big.length);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("never cuts a character in two", () => {
    const bytes = Buffer.from("aé");
    expect(JobLog.completeRunes(bytes.subarray(0, 2)).toString()).toBe("a");
    expect(JobLog.completeRunes(bytes).toString()).toBe("aé");
  });
});

describe("images in the stream", () => {
  it("replaces an image body and drops the structured tool result copy", () => {
    const line = JSON.stringify({
      type: "user",
      message: {
        content: [
          {
            type: "image",
            source: {
              type: "base64",
              media_type: "image/png",
              data: "A".repeat(4096),
            },
          },
        ],
      },
      tool_use_result: { big: true },
    });
    const stripped = JSON.parse(stripImages(line));
    expect(stripped.tool_use_result).toBeUndefined();
    expect(stripped.message.content[0].source.data).toBe("[image/png, 3 KB]");
    expect(stripImages("not json image")).toBe("not json image");
  });

  it("keeps the ChatGPT account's email out of a Codex job's log (#Q6084)", () => {
    // What codex-acp 2.16.1 sends on a real login, the address aside.
    const private_ =
      '{"jsonrpc":"2.0","method":"_auth/status_update","params":{"authStatus":{"kind":"account","label":"ChatGPT Free","account":{"email":"jane.doe@example.com","plan":"free"}}}}';
    const public_ =
      '{"jsonrpc":"2.0","method":"auth/status_update","params":{"state":"authenticated","accounts":[{"label":"jane.doe@example.com","active":true,"email":"jane.doe@example.com"}]}}';
    expect(JSON.parse(stripAccountEmail(private_)).params.authStatus).toEqual({
      kind: "account",
      label: "ChatGPT Free",
      account: { email: "<redacted>", plan: "free" },
    });
    expect(JSON.parse(stripAccountEmail(public_)).params.accounts).toEqual([
      { label: "<redacted>", active: true, email: "<redacted>" },
    ]);
    // An agent's own words about that message are not that message.
    const said =
      '{"jsonrpc":"2.0","method":"session/update","params":{"update":{"text":"auth/status_update names jane.doe@example.com"}}}';
    expect(stripAccountEmail(said)).toBe(said);
    const broken = "auth/status_update jane.doe@example.com";
    expect(stripAccountEmail(broken)).toBe(broken);
  });
});

describe("the host's own settings", () => {
  it("refuses a Claude setting that would win over the job's account", async () => {
    const dir = await mkdtemp(join(tmpdir(), "bay-settings-"));
    try {
      const file = join(dir, "settings.json");
      await writeFile(
        file,
        JSON.stringify({ env: { ANTHROPIC_API_KEY: "sk" }, model: "opus" }),
      );
      expect(
        claudeSettingsOverride([file], "CLAUDE_CODE_OAUTH_TOKEN"),
      ).toContain("env.ANTHROPIC_API_KEY");
      expect(claudeSettingsOverride([file], "ANTHROPIC_API_KEY")).toContain(
        "env.ANTHROPIC_API_KEY",
      );
      await writeFile(
        file,
        JSON.stringify({ env: { ANTHROPIC_API_KEY: "0" } }),
      );
      expect(
        claudeSettingsOverride([file], "CLAUDE_CODE_OAUTH_TOKEN"),
      ).toBeUndefined();
      await mkdir(join(dir, "copilot"));
      await writeFile(
        join(dir, "copilot", "providers.json"),
        '// mine\n{"providers":[{}]}',
      );
      expect(copilotProviderOverride(join(dir, "copilot"))).toContain(
        "declares 1 model provider",
      );
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("reads agy's sign-in, quota and models", () => {
    const usage = JSON.stringify({
      status: "SUCCESS",
      command: {
        data: {
          groups: [
            {
              name: "Pro",
              buckets: [
                { window: "7d", remaining_fraction: 0.5 },
                { window: "5h", remaining_fraction: 0.9 },
              ],
            },
          ],
        },
      },
    });
    expect(parseAgyUsage(usage, "", 0)).toEqual({
      signedIn: true,
      quota: [
        { label: "5h", group: "Pro", usedPercent: 10, resetsAt: "" },
        { label: "7d", group: "Pro", usedPercent: 50, resetsAt: "" },
      ],
    });
    expect(parseAgyUsage("", "Error: not logged in", 1)).toEqual({
      signedIn: false,
    });
    expect(parseAgyUsage("", "network down", 1)).toEqual({});
    expect(parseAgyModels("gemini-3-pro\tGemini 3 Pro\nBad Model\n")).toEqual([
      { id: "gemini-3-pro", label: "Gemini 3 Pro" },
    ]);
  });

  // The answers codex-cli 0.178.0 gave (#Q6073).
  it("reads Codex's sign-in, quota and models", () => {
    expect(parseCodexStatus("\nLogged in using ChatGPT\n", 0)).toEqual({
      signedIn: true,
      account: "ChatGPT",
    });
    expect(parseCodexStatus("\nNot logged in\n", 1)).toEqual({
      signedIn: false,
    });
    expect(parseCodexStatus("spawn codex ENOENT", 1)).toEqual({});
    const limit = {
      limitId: "codex",
      limitName: null,
      primary: {
        usedPercent: 42,
        windowDurationMins: 300,
        resetsAt: 1797937035,
      },
      secondary: {
        usedPercent: 7,
        windowDurationMins: 10080,
        resetsAt: null,
      },
    };
    const quota = [
      { label: "5h", usedPercent: 42, resetsAt: "2026-12-22T10:57:15.000Z" },
      { label: "weekly", usedPercent: 7 },
    ];
    expect(
      parseCodexQuota({
        rateLimits: limit,
        rateLimitsByLimitId: { codex: limit },
      }),
    ).toEqual(quota);
    expect(parseCodexQuota({ rateLimits: limit })).toEqual(quota);
    expect(parseCodexQuota(undefined)).toBeUndefined();
    expect(
      parseCodexModels({
        data: [
          { id: "gpt-6.2-sol", displayName: "GPT-6.2-Sol", hidden: false },
          { id: "gpt-hidden", hidden: true },
          { id: "Bad Model" },
        ],
      }),
    ).toEqual([{ id: "gpt-6.2-sol", label: "GPT-6.2-Sol" }]);
    expect(parseCodexModels({})).toBeUndefined();
  });

  it("probes Codex through its app server, which leaves once its stdin closes", async () => {
    const home = await mkdtemp(join(tmpdir(), "bay-codex-"));
    try {
      const bin = join(home, ".npm-global", "bin");
      await mkdir(bin, { recursive: true });
      await writeFile(
        join(bin, "codex-acp"),
        `#!${process.execPath}
const args = process.argv.slice(2).join(" ");
if (args === "cli login status") { console.error("Logged in using ChatGPT"); process.exit(0); }
if (args !== "cli app-server") process.exit(2);
let ready = false;
const say = (o) => process.stdout.write(JSON.stringify(o) + "\\n");
require("node:readline").createInterface({ input: process.stdin }).on("line", (line) => {
  const m = JSON.parse(line);
  if (m.method === "initialize") return setTimeout(() => say({ id: m.id, result: {} }), 20);
  if (m.method === "initialized") { ready = true; return say({ method: "note", params: {} }); }
  if (!ready) return say({ id: m.id, error: { message: "not initialized" } });
  if (m.method === "model/list") return say({ id: m.id, result: { data: [{ id: "gpt-6.2-sol" }] } });
  say({ id: m.id, result: { rateLimits: { primary: { usedPercent: 12.4, windowDurationMins: 300 } } } });
}).on("close", () => process.exit(0));
`,
      );
      await chmod(join(bin, "codex-acp"), 0o755);
      const alepha = Alepha.create();
      await writeFile(join(home, "config.json"), "{}");
      await alepha.inject(ConfigStore).load(join(home, "config.json"));
      const probes = alepha.inject(ToolProbes);
      const user: JobsUser = {
        name: "me",
        uid: process.getuid!(),
        gid: process.getgid!(),
        home,
        asSelf: true,
      };
      expect(await probes.probe(user, "codex")).toEqual({
        signedIn: true,
        account: "ChatGPT",
        quota: [{ label: "5h", usedPercent: 12 }],
        models: [{ id: "gpt-6.2-sol" }],
      });
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  });

  it("runs Codex with full access and refuses it any agent account", () => {
    const codex = AGENT_ADAPTERS.codex!;
    expect(codex.env.INITIAL_AGENT_MODE).toBe("agent-full-access");
    expect(codex.args({ prompt: "go", model: "gpt-6.2-sol" })).toEqual([]);
    for (const env of ["OPENAI_API_KEY", "CODEX_API_KEY"]) {
      expect(() =>
        parseJobSpec(
          agentSpec({
            agent: "codex",
            agentAccount: { env, value: "s".repeat(24) },
          }),
          LORE,
        ),
      ).toThrow("codex takes no agent account: it signs in on the host");
    }
  });

  it("disallows Claude Code's own AskUserQuestion in every run: a job asks through Lore's ask tool", () => {
    const claude = AGENT_ADAPTERS.claude!;
    for (const run of [
      { prompt: "go" },
      { prompt: "go", input: true },
      { prompt: "go", json: true },
    ]) {
      const args = claude.args(run);
      const at = args.indexOf("--disallowedTools");
      expect(at).toBeGreaterThan(0);
      expect(args[at + 1]).toBe("AskUserQuestion");
    }
  });

  it("passes the job key to Claude's MCP config by name, never by value", () => {
    expect(claudeMcpConfig(`${LORE}/mcp`)).toContain("${LORE_JOB_KEY}");
  });
});

describe("the ACP client", () => {
  it("opens a session, prompts, answers permission requests and closes", () => {
    const sent: any[] = [];
    const logged: string[] = [];
    let ended = false;
    const client = new AcpClient({
      cwd: "/work",
      prompt: "fix it",
      mcpUrl: `${LORE}/mcp`,
      key: "job-key-secret",
      version: "1.0.0",
      logOwn: (line) => logged.push(line),
      note: () => {},
    });
    client.start(
      (line) => sent.push(JSON.parse(line)),
      () => (ended = true),
    );
    expect(sent[0].method).toBe("initialize");
    client.line(
      JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        result: { agentCapabilities: { mcpCapabilities: { http: true } } },
      }),
    );
    expect(sent[1].method).toBe("session/new");
    expect(sent[1].params.mcpServers[0].headers[0].value).toBe(
      "Bearer job-key-secret",
    );
    expect(logged.join("")).not.toContain("job-key-secret");
    client.line(
      JSON.stringify({ jsonrpc: "2.0", id: 2, result: { sessionId: "s-1" } }),
    );
    expect(sent[2]).toEqual(
      expect.objectContaining({ method: "session/prompt" }),
    );
    client.line(
      JSON.stringify({
        jsonrpc: "2.0",
        id: 99,
        method: "session/request_permission",
        params: {
          options: [
            { optionId: "no", kind: "reject_once" },
            { optionId: "yes", kind: "allow_once" },
          ],
        },
      }),
    );
    expect(sent[3].result.outcome.optionId).toBe("yes");
    client.poke("one more thing");
    client.line(
      JSON.stringify({
        jsonrpc: "2.0",
        id: 3,
        result: { stopReason: "cancelled" },
      }),
    );
    expect(ended).toBe(false);
    client.line(
      JSON.stringify({
        jsonrpc: "2.0",
        id: 4,
        result: { stopReason: "end_turn" },
      }),
    );
    expect(ended).toBe(true);
    expect(() => client.poke("late")).toThrow(/finishing/);
  });

  it("fails before session/new on an agent declaring no MCP over HTTP", () => {
    const sent: any[] = [];
    let ended = false;
    const client = new AcpClient({
      cwd: "/work",
      prompt: "fix it",
      mcpUrl: `${LORE}/mcp`,
      key: "job-key-secret",
      version: "1.0.0",
      logOwn: () => {},
      note: () => {},
    });
    client.start(
      (line) => sent.push(JSON.parse(line)),
      () => (ended = true),
    );
    client.line(
      JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        result: {
          agentCapabilities: { loadSession: true },
          agentInfo: { name: "Copilot", version: "1.0.20" },
        },
      }),
    );
    expect(sent).toHaveLength(1);
    expect(ended).toBe(true);
    expect(client.failure).toContain(
      "Copilot 1.0.20 declares no MCP server over HTTP",
    );
    expect(client.failure).toContain("copilot update");
  });

  it("asks no MCP capability of a run given no server", () => {
    expect(AcpClient.mcpRefusal(undefined, {})).toBe("");
    expect(
      AcpClient.mcpRefusal(`${LORE}/mcp`, {
        agentCapabilities: { mcpCapabilities: { http: true, sse: true } },
      }),
    ).toBe("");
    expect(AcpClient.mcpRefusal(`${LORE}/mcp`, {})).toMatch(
      /^the agent declares no MCP server/,
    );
  });

  /** Codex's side of a run (#Q6073): what codex-acp 2.16.1 answers. */
  const codexRun = (options: { model?: string; keepOpen?: boolean } = {}) => {
    const sent: any[] = [];
    const run = { ended: false, idle: 0 };
    const client = new AcpClient({
      cwd: "/work",
      prompt: "fix it",
      version: "1.0.0",
      modelMethod: "session/set_config_option",
      logOwn: () => {},
      note: () => {},
      onTurnEnd: () => run.idle++,
      ...options,
    });
    client.start(
      (line) => sent.push(JSON.parse(line)),
      () => (run.ended = true),
    );
    const answer = (id: number, body: Record<string, unknown>) =>
      client.line(JSON.stringify({ jsonrpc: "2.0", id, ...body }));
    answer(1, { result: { _meta: { steering: { supported: true } } } });
    answer(2, { result: { sessionId: "s-1" } });
    return { client, sent, run, answer };
  };

  it("sets Codex's model as a config option before the first prompt", () => {
    const { client, sent, run, answer } = codexRun({ model: "gpt-6.2-sol" });
    expect(sent[2]).toMatchObject({
      method: "session/set_config_option",
      params: { sessionId: "s-1", configId: "model", value: "gpt-6.2-sol" },
    });
    answer(3, { result: { configOptions: [] } });
    expect(sent[3].method).toBe("session/prompt");
    client.close();

    const refused = codexRun({ model: "nope-1" });
    refused.answer(3, { error: { code: -32602, message: "Invalid params" } });
    expect(refused.client.failure).toContain("refused the model nope-1");
    expect(refused.run.ended).toBe(true);
    expect(run.ended).toBe(true);
  });

  it("steers a poke into the running turn, and ends once both are answered", () => {
    const { client, sent, run, answer } = codexRun();
    client.poke("look at the tests");
    expect(sent[3]).toMatchObject({
      method: "_session/steering",
      params: {
        sessionId: "s-1",
        prompt: [{ type: "text", text: "look at the tests" }],
        _meta: { steering: { idleBehavior: "promptRequired" } },
      },
    });
    answer(3, { result: { stopReason: "end_turn" } });
    expect(run.ended).toBe(false);
    answer(4, { result: { outcome: "injected" } });
    expect(run.ended).toBe(true);
    expect(sent).toHaveLength(4);
  });

  it("prompts with a poke the turn ended too soon to take", () => {
    for (const body of [
      { result: { outcome: "promptRequired" } },
      { result: { outcome: "failed" } },
      { error: { code: -32603, message: "Internal error" } },
    ]) {
      const { client, sent, run, answer } = codexRun();
      client.poke("one more thing");
      answer(3, { result: { stopReason: "end_turn" } });
      answer(4, body);
      expect(sent[4]).toMatchObject({
        method: "session/prompt",
        params: { prompt: [{ type: "text", text: "one more thing" }] },
      });
      expect(run.ended).toBe(false);
      answer(5, { result: { stopReason: "end_turn" } });
      expect(run.ended).toBe(true);
    }
  });

  it("reads Codex's reply without its warnings, and why a turn failed", () => {
    const chunk = (text: string, messageId?: string) =>
      JSON.stringify({
        method: "session/update",
        params: {
          update: {
            sessionUpdate: "agent_message_chunk",
            ...(messageId ? { messageId } : {}),
            content: { type: "text", text },
          },
        },
      });
    const read = (...lines: string[]) => {
      const reader = new AcpResult();
      for (const line of lines) reader.line(line);
      return reader.final();
    };
    expect(
      read(
        chunk(
          "Warning: Heads up, you have less than 10% of your weekly limit left.",
        ),
        chunk("Half, ", "m1"),
        '{"id":4,"result":{"outcome":"injected"}}',
        chunk("then done.", "m1"),
        '{"id":3,"result":{"stopReason":"end_turn"}}',
      ),
    ).toEqual({ reply: "Half, then done.", isError: false });
    expect(
      read(
        chunk("Codex can't reach chatgpt.com.\n\n"),
        '{"id":3,"error":{"code":-32603,"message":"Internal error"}}',
      ),
    ).toEqual({ reply: "Codex can't reach chatgpt.com.", isError: true });
    expect(
      read(
        '{"id":3,"error":{"code":-32003,"message":"You have hit your usage limit."}}',
      ),
    ).toEqual({
      reply: "quota_exceeded: You have hit your usage limit.",
      isError: true,
    });
  });

  it("merges streamed chunks into one line", () => {
    const lines: string[] = [];
    const merger = new ChunkMerger((line) => lines.push(line));
    const chunk = (text: string) =>
      JSON.stringify({
        method: "session/update",
        params: {
          sessionId: "s",
          update: {
            sessionUpdate: "agent_message_chunk",
            messageId: "m",
            content: { type: "text", text },
          },
        },
      });
    merger.line(chunk("Hel"));
    merger.line(chunk("lo"));
    merger.line('{"id":3}');
    expect(lines).toHaveLength(2);
    expect(JSON.parse(lines[0]!).params.update.content.text).toBe("Hello");
  });
});

describe("Claude's input", () => {
  const TASKS = (count: number) => ({
    type: "system",
    subtype: "background_tasks_changed",
    tasks: Array.from({ length: count }, () => ({})),
  });

  const closing = (settleMillis: number) => {
    const calls: string[] = [];
    const closer = new InputCloser(
      {
        onTurnEnd: () => calls.push("end"),
        onTurnStart: () => calls.push("start"),
      },
      false,
      settleMillis,
    );
    const feed = (...events: Array<Record<string, unknown>>) => {
      for (const event of events) closer.line(JSON.stringify(event));
    };
    return { calls, closer, feed };
  };

  it("closes at once when a turn ends with no background task left", () => {
    const { calls, feed } = closing(60_000);
    feed(TASKS(1), TASKS(0), DONE);
    expect(calls).toEqual(["end"]);
  });

  it("closes shortly after the last background task when no turn follows (#Q6055)", async () => {
    const { calls, feed } = closing(20);
    feed(TASKS(1), DONE, TASKS(0));
    expect(calls).toEqual([]);
    await Bun.sleep(100);
    expect(calls).toEqual(["end"]);
  });

  it("stays open for the turn that reads the last background task's result (#Q6055)", async () => {
    // The order job 8991b837 wrote.
    const { calls, feed } = closing(20);
    feed(INIT, TASKS(1), DONE);
    feed(TASKS(0), INIT);
    await Bun.sleep(100);
    expect(calls).toEqual(["start", "start"]);
    feed(TASKS(1), DONE);
    await Bun.sleep(100);
    expect(calls).toEqual(["start", "start"]);
    feed(TASKS(0), INIT, DONE);
    expect(calls).toEqual(["start", "start", "start", "end"]);
    await Bun.sleep(100);
    expect(calls).toHaveLength(4);
  });

  it("gives a message sent during the wait the time its turn takes to start (#Q6055)", async () => {
    const { calls, closer, feed } = closing(300);
    feed(TASKS(1), DONE, TASKS(0));
    await Bun.sleep(200);
    closer.sent();
    await Bun.sleep(200);
    expect(calls).toEqual([]);
    feed(INIT);
    await Bun.sleep(400);
    expect(calls).toEqual(["start"]);
    // Nothing held: a message sent mid-turn starts no wait.
    closer.sent();
    await Bun.sleep(400);
    expect(calls).toEqual(["start"]);
  });

  it("reports no held end once the process is gone, or once a new task runs", async () => {
    const gone = closing(20);
    gone.feed(TASKS(1), DONE, TASKS(0));
    gone.closer.end();
    const again = closing(20);
    again.feed(TASKS(1), DONE, TASKS(0), TASKS(1));
    await Bun.sleep(100);
    expect(gone.calls).toEqual([]);
    expect(again.calls).toEqual([]);
  });

  const replay = (events: Array<Record<string, unknown>>) => {
    const calls: string[] = [];
    const closer = new InputCloser({
      onTurnEnd: () => calls.push("end"),
      onTurnStart: () => calls.push("start"),
    });
    return events.map((event) => {
      calls.length = 0;
      closer.line(JSON.stringify(event));
      return calls.join();
    });
  };
  const INIT = { type: "system", subtype: "init" };
  const EMPTY = { type: "result", num_turns: 0, duration_ms: 70, result: "" };
  const DONE = { type: "result", num_turns: 4, result: "done" };

  it("does not end a resumed job on the empty turn it opens with (#Q5957)", () => {
    expect(
      replay([
        { type: "system", subtype: "task_notification", status: "killed" },
        INIT,
        EMPTY,
        INIT,
        { type: "user" },
        DONE,
      ]),
    ).toEqual(["", "start", "", "start", "start", "end"]);
  });

  it("starts again after its last turn, and ends again even on an empty one (#Q5957)", () => {
    expect(replay([INIT, DONE, INIT, DONE, INIT, EMPTY])).toEqual([
      "start",
      "end",
      "start",
      "end",
      "start",
      "end",
    ]);
  });

  it("ends on a turn that failed or answered before reaching the model", () => {
    expect(
      replay([{ type: "result", num_turns: 0, is_error: true, result: "" }]),
    ).toEqual(["end"]);
    expect(
      replay([{ type: "result", num_turns: 0, result: "Unknown command" }]),
    ).toEqual(["end"]);
  });

  it("keeps the reply and figures of the turn that worked, not an empty one's", () => {
    const reader = new ClaudeResult();
    reader.line(JSON.stringify(EMPTY));
    expect(reader.final()?.reply).toBe("");
    reader.line(JSON.stringify(DONE));
    reader.line(JSON.stringify(EMPTY));
    expect(reader.final()?.reply).toBe("done");
    expect(reader.totals()?.turns).toBe(4);
  });
});

describe("the idle guard", () => {
  it("pokes once, then stops a job that stays silent", async () => {
    let now = 0;
    const pokes: string[] = [];
    let stopped: IdleError | undefined;
    const guard = new IdleGuard(
      60,
      (t) => pokes.push(t),
      () => {},
      (e) => (stopped = e),
      () => now,
      5,
    );
    now = 61_000;
    await Bun.sleep(20);
    expect(pokes).toHaveLength(1);
    expect(stopped).toBeUndefined();
    now = 122_000;
    await Bun.sleep(20);
    expect(stopped?.message).toContain("no output for 1 min");
    guard.end();
  });

  it("does not poke a job that writes", async () => {
    let now = 0;
    const pokes: string[] = [];
    const guard = new IdleGuard(
      60,
      (t) => pokes.push(t),
      () => {},
      () => {},
      () => now,
      5,
    );
    now = 50_000;
    guard.output();
    now = 100_000;
    await Bun.sleep(20);
    expect(pokes).toHaveLength(0);
    guard.end();
  });
});

describe("workspace locks", () => {
  it("lets readers share and refuses a writer among them", async () => {
    const locks = new WorkspaceLocks();
    const reader = await locks.tryShared("w");
    expect(reader).toBeDefined();
    expect(locks.tryExclusive("w")).toBeUndefined();
    reader!();
    const writer = locks.tryExclusive("w");
    expect(await locks.tryShared("w")).toBeUndefined();
    writer!();
    const first = await locks.mutex("m");
    let second = false;
    void locks.mutex("m").then((release) => {
      second = true;
      release();
    });
    await Bun.sleep(5);
    expect(second).toBe(false);
    first();
    await Bun.sleep(5);
    expect(second).toBe(true);
  });
});

describe("Lore's config push", () => {
  it("keeps the runner keys only this machine knows", () => {
    const from = {
      lore: { url: "x" },
      runners: {
        user: "bay-runner",
        path: "/opt/bin:/usr/bin",
        workDir: "/srv/jobs",
        enabled: false,
      },
    };
    const to: Record<string, any> = {
      runners: { enabled: true, user: "root" },
      metrics: { enabled: true },
    };
    MachineLink.keepMachineLocalKeys(from, to);
    expect(to.runners).toEqual({
      enabled: true,
      user: "bay-runner",
      path: "/opt/bin:/usr/bin",
      workDir: "/srv/jobs",
    });
    const bare: Record<string, any> = {};
    MachineLink.keepMachineLocalKeys({ runners: { user: "bay-runner" } }, bare);
    expect(bare).toEqual({ runners: { user: "bay-runner" } });
  });
});

describe("bay doctor's runners.tools (#Q5267)", () => {
  const jobs = { name: "bay-agent", asSelf: false };
  const agent = (name: string, signedIn?: boolean) => ({
    name,
    kind: "agent",
    found: true,
    ...(signedIn === undefined ? {} : { signedIn }),
  });
  const tool = (name: string, signedIn?: boolean) => ({
    name,
    kind: "tool",
    found: true,
    ...(signedIn === undefined ? {} : { signedIn }),
  });

  it("does not warn for a signed-out claude, copilot or gh: jobs get Lore's credentials", () => {
    const verdict = RunnersDoctorChecks.toolsVerdict(
      [agent("claude", false), agent("copilot", false), tool("gh", false)],
      jobs,
    );
    expect(verdict.status).toBe("ok");
    expect(verdict.detail).toContain(
      "claude: no host sign-in (jobs use the project's agent account)",
    );
    expect(verdict.detail).toContain(
      "copilot: no host sign-in (jobs use the project's agent account)",
    );
    expect(verdict.detail).toContain(
      "gh: no host sign-in (jobs get their own token)",
    );
    expect(verdict.detail).not.toContain("signed out");
    expect(verdict.detail).not.toContain("auth login");
  });

  it("warns for a signed-out antigravity, with its sign-in command", () => {
    const verdict = RunnersDoctorChecks.toolsVerdict(
      [agent("claude", false), agent("antigravity", false)],
      jobs,
    );
    expect(verdict.status).toBe("warn");
    expect(verdict.detail).toContain(
      "antigravity signed out (sudo -iu bay-agent agy acp --login)",
    );
    expect(verdict.detail).toContain("claude: no host sign-in");
  });

  it("warns for a signed-out codex, with its sign-in command", () => {
    const verdict = RunnersDoctorChecks.toolsVerdict(
      [agent("claude", false), agent("codex", false)],
      jobs,
    );
    expect(verdict.status).toBe("warn");
    expect(verdict.detail).toContain(
      "codex signed out (sudo -iu bay-agent codex-acp cli login --device-auth)",
    );
  });

  it("still fails with no agent CLI, and warns on a signed-in lore", () => {
    expect(
      RunnersDoctorChecks.toolsVerdict([tool("gh", false)], jobs).status,
    ).toBe("fail");
    expect(
      RunnersDoctorChecks.toolsVerdict(
        [agent("claude", true), tool("lore", true)],
        jobs,
      ).status,
    ).toBe("warn");
  });
});

describe("pull request checks (#Q5368)", () => {
  const user: JobsUser = {
    name: "bay-agent",
    uid: 1001,
    gid: 1001,
    home: "/tmp/bay-agent",
    asSelf: false,
  };

  class FakeProcessRunner extends ProcessRunner {
    public calls: Array<{ binary: string; args: string[] }> = [];
    public responder: (binary: string, args: string[]) => RunResult = () => ({
      stdout: "",
      stderr: "",
      code: 0,
    });

    public override lookPath(_home: string, binary: string): string {
      return `/usr/bin/${binary}`;
    }

    public override async tool(
      _user: JobsUser,
      binary: string,
      args: string[],
    ): Promise<RunResult> {
      this.calls.push({ binary, args });
      return this.responder(binary, args);
    }
  }

  const setup = () => {
    const alepha = Alepha.create().with({
      provide: ProcessRunner,
      use: FakeProcessRunner,
    });
    return {
      runner: alepha.inject(FakeProcessRunner),
      workspaces: alepha.inject(Workspaces),
      probes: alepha.inject(ToolProbes),
    };
  };

  it("skips gh in checkPullRequest and requireSignedIn for read PR jobs", async () => {
    const { runner, workspaces, probes } = setup();
    runner.responder = () => ({ stdout: "", stderr: "not logged in", code: 1 });
    const spec = parseJobSpec(
      agentSpec({
        agentAccount: { env: "CLAUDE_CODE_OAUTH_TOKEN", value: "x".repeat(24) },
        source: {
          mode: "read",
          repository: "https://github.com/acme/app",
          ref: "pull/42/head",
        },
      }),
      LORE,
    );
    await workspaces.checkPullRequest({ user }, spec);
    await probes.requireSignedIn(user, spec);
    expect(runner.calls).toEqual([]);
  });

  const expectReject = async (
    promise: Promise<unknown>,
    pattern: RegExp,
  ): Promise<void> => {
    try {
      await promise;
    } catch (error) {
      expect(error instanceof Error ? error.message : String(error)).toMatch(
        pattern,
      );
      return;
    }
    expect.unreachable(`expected promise to reject matching ${pattern}`);
  };

  it("resolves headRefName without asking for author on write PR jobs and refuses forks or bad refs", async () => {
    const { runner, probes } = setup();
    runner.responder = (binary, args) => {
      if (binary === "gh" && args[0] === "auth") {
        return { stdout: "", stderr: "not logged in", code: 1 };
      }
      return { stdout: "", stderr: "", code: 0 };
    };
    const writeSpec = () =>
      parseJobSpec(
        agentSpec({
          agentAccount: {
            env: "CLAUDE_CODE_OAUTH_TOKEN",
            value: "x".repeat(24),
          },
          source: {
            mode: "write",
            repository: "https://github.com/acme/app",
            ref: "pull/42/head",
          },
        }),
        LORE,
      );

    await expectReject(
      probes.requireSignedIn(user, writeSpec()),
      /gh CLI is signed out/,
    );

    const resolved = setup();
    resolved.runner.responder = () => ({
      stdout: JSON.stringify({
        isCrossRepository: false,
        headRefName: "fix/login",
      }),
      stderr: "",
      code: 0,
    });
    const resolvedSpec = writeSpec();
    await resolved.workspaces.checkPullRequest({ user }, resolvedSpec);
    expect(resolvedSpec.source?.branch).toBe("fix/login");
    expect(resolved.runner.calls).toEqual([
      {
        binary: "gh",
        args: [
          "pr",
          "view",
          "42",
          "--repo",
          "acme/app",
          "--json",
          "isCrossRepository,headRefName",
        ],
      },
    ]);

    const fork = setup();
    fork.runner.responder = () => ({
      stdout: JSON.stringify({
        isCrossRepository: true,
        headRefName: "fix/login",
      }),
      stderr: "",
      code: 0,
    });
    await expectReject(
      fork.workspaces.checkPullRequest({ user }, writeSpec()),
      /comes from a fork/,
    );

    const badRef = setup();
    badRef.runner.responder = () => ({
      stdout: JSON.stringify({
        isCrossRepository: false,
        headRefName: "pull/42/head",
      }),
      stderr: "",
      code: 0,
    });
    await expectReject(
      badRef.workspaces.checkPullRequest({ user }, writeSpec()),
      /is not one this bay checks out/,
    );
  });
});
