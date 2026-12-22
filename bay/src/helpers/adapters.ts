import { AlephaError } from "alepha";

import type { ResultReader } from "../runners/results.ts";
import { AcpResult, ClaudeResult } from "../runners/results.ts";

/**
 * What one run of an agent CLI is asked for. The command line is built
 * from these fields and the adapter, never taken from Lore.
 */
export interface AgentRun {
  prompt: string;
  model?: string;
  mcpUrl?: string;
  json?: boolean;
  sessionId?: string;
  resume?: boolean;
  /** Read user messages as stream-json on stdin. */
  input?: boolean;
  partialMessages?: boolean;
}

/**
 * An agent CLI, the one place one is named. The job key travels in the
 * run's environment only (`LORE_JOB_KEY`), which the CLI expands in its MCP
 * config, or in an ACP `session/new` header: never on a command line.
 */
export interface AgentAdapter {
  name: string;
  binary: string;
  /** Where its installers put it under the user's home. */
  homeBin: string[];
  versionArgs: string[];
  env: Record<string, string>;
  /** The variables an agent account may sign it in with. */
  accountEnv: string[];
  args: (run: AgentRun) => string[];
  sessions: boolean;
  messages: boolean;
  json: boolean;
  /** Driven over the Agent Client Protocol on its stdin and stdout. */
  acp: boolean;
  /**
   * The ACP call that sets its model, when it takes none on the command
   * line. Codex's `session/set_model` refuses a plain model id: it wants
   * `<model>[<effort>]`, so its model is a config option (#Q6073).
   */
  acpModel?: "session/set_model" | "session/set_config_option";
  result: () => ResultReader;
}

export const JOB_KEY_ENV = "LORE_JOB_KEY";
export const MCP_SERVER_NAME = "lore";

export const claudeMcpConfig = (url: string): string =>
  JSON.stringify({
    mcpServers: {
      [MCP_SERVER_NAME]: {
        type: "http",
        url,
        headers: { Authorization: `Bearer \${${JOB_KEY_ENV}}` },
      },
    },
  });

export const AGENT_ADAPTERS: Record<string, AgentAdapter> = {
  antigravity: {
    name: "antigravity",
    binary: "agy",
    homeBin: [".local/bin", "bin"],
    versionArgs: ["--version"],
    env: {},
    accountEnv: [],
    sessions: true,
    messages: true,
    json: true,
    acp: true,
    acpModel: "session/set_model",
    result: () => new AcpResult(),
    args: () => [
      "acp",
      "--dangerously-skip-permissions",
      "--disable-telemetry",
    ],
  },
  claude: {
    name: "claude",
    binary: "claude",
    homeBin: [".local/bin", ".claude/local", ".npm-global/bin", "bin"],
    versionArgs: ["--version"],
    env: {
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
      DISABLE_AUTOUPDATER: "1",
    },
    accountEnv: ["CLAUDE_CODE_OAUTH_TOKEN", "ANTHROPIC_API_KEY"],
    sessions: true,
    messages: true,
    json: true,
    acp: false,
    result: () => new ClaudeResult(),
    args: (run) => {
      let args = [
        "-p",
        run.prompt,
        "--output-format",
        "stream-json",
        "--verbose",
        "--permission-mode",
        "bypassPermissions",
      ];
      if (run.input) {
        args = [
          "-p",
          "--input-format",
          "stream-json",
          "--output-format",
          "stream-json",
          "--verbose",
          "--replay-user-messages",
          "--permission-mode",
          "bypassPermissions",
        ];
        if (run.partialMessages) args.push("--include-partial-messages");
      }
      if (run.json) {
        args = [
          "-p",
          run.prompt,
          "--output-format",
          "json",
          "--permission-mode",
          "bypassPermissions",
        ];
      }
      // A headless run cannot answer Claude Code's own question tool: a job
      // asks a member through Lore's `ask` MCP tool instead.
      args.push("--disallowedTools", "AskUserQuestion");
      if (run.model) args.push("--model", run.model);
      if (run.sessionId && run.resume) args.push("--resume", run.sessionId);
      else if (run.sessionId) args.push("--session-id", run.sessionId);
      if (run.mcpUrl) {
        args.push(
          "--mcp-config",
          claudeMcpConfig(run.mcpUrl),
          "--strict-mcp-config",
        );
      }
      return args;
    },
  },
  // OpenAI Codex, through its ACP adapter: one npm package that brings its
  // own `codex` (`codex-acp cli ...`). Signed in on the host only, with a
  // ChatGPT subscription (#Q6073): Codex rewrites its login file as it
  // refreshes, so no copy of it can be an account Lore holds.
  codex: {
    name: "codex",
    binary: "codex-acp",
    homeBin: [".npm-global/bin", ".local/bin", "bin"],
    versionArgs: ["--version"],
    env: { INITIAL_AGENT_MODE: "agent-full-access", NO_BROWSER: "1" },
    accountEnv: [],
    sessions: true,
    messages: true,
    json: true,
    acp: true,
    acpModel: "session/set_config_option",
    result: () => new AcpResult(),
    args: () => [],
  },
  copilot: {
    name: "copilot",
    binary: "copilot",
    homeBin: [".npm-global/bin", ".local/bin", "bin"],
    versionArgs: ["--version"],
    env: { COPILOT_AUTO_UPDATE: "false" },
    accountEnv: ["COPILOT_GITHUB_TOKEN"],
    sessions: true,
    messages: true,
    json: true,
    acp: true,
    result: () => new AcpResult(),
    args: (run) => {
      const args = [
        "--acp",
        "--allow-all-tools",
        "--no-ask-user",
        "--no-auto-update",
        "--disable-builtin-mcps",
        "--secret-env-vars=COPILOT_GITHUB_TOKEN",
      ];
      if (run.model) args.push("--model", run.model);
      return args;
    },
  },
};

export const adapterNames = (): string[] => Object.keys(AGENT_ADAPTERS).sort();

export const adapterFor = (name: string): AgentAdapter => {
  const adapter = AGENT_ADAPTERS[name];
  if (!adapter) {
    throw new AlephaError(
      `unknown agent "${name}": this bay runs ${adapterNames().join(", ")}`,
    );
  }
  return adapter;
};

/** The other tools a job may use, reported in the inventory. */
export const JOB_TOOLS = [
  "docker",
  "node",
  "bun",
  "git",
  "gh",
  "playwright-cli",
  "cf",
  "lore",
];

/**
 * Cloudflare's `cf` and Cloud Foundry's share the name: a version from the
 * wrong one would read as the right tool installed.
 */
export const cfIsCloudflares = (out: string): boolean =>
  out.toLowerCase().includes("cloudflare") || out.includes("cf · v");
