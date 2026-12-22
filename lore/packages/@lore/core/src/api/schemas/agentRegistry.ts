/*
 * Browser-loadable (#Q4666, epic #E189): the single table of agent CLIs and
 * their account kinds that Lore knows, mirrored against Bay's
 * `bay/src/runners/adapters.ts`. Both `@lore/core` and `@lore/prompts` (api and
 * web) read from here instead of branching on `"claude"` or `"copilot"`.
 *
 * Labels stay in the locales, keyed by agent and kind. JSX icons stay in
 * `@lore/core/web`'s `AgentAvatar.tsx`, typed exhaustively on
 * `AgentAccountAgent`.
 */

/**
 * One model family an agent CLI runs, as the run dialog offers it: the
 * family's alias, and the id of its latest version, which a run sends.
 */
export interface AgentModelChoice {
  /**
   * The family: `claude-opus`. A run may name it instead of
   * the id; the server resolves it to `model`.
   */
  alias: string;
  /**
   * The family's latest model id today.
   */
  model: string;
}

/**
 * How a running agent handles a poke (`job-message`): Claude Code reads it
 * after the tool call it is running (`waits`); ACP agents such as Copilot
 * stop the running tool call and read it at once (`interrupts`).
 */
export type AgentPokeSemantics = "waits" | "interrupts";

/**
 * The transcript format `AgentTranscript` dispatches on for an agent CLI.
 */
export type AgentTranscriptParser = "claude" | "acp";

/**
 * Pure per-agent facts shared by Lore's server and web UI.
 */
export interface AgentSpec<TAgent extends string = string> {
  /**
   * Bay's adapter name (`claude`, `copilot`, `antigravity`, `codex`).
   */
  readonly id: TAgent;
  /**
   * The agent's name in English, for server-side refusal messages.
   */
  readonly name: string;
  /**
   * True when this CLI signs in exclusively on the host and takes no Lore
   * agent account (e.g. `antigravity`).
   */
  readonly hostOnly?: boolean;
  /**
   * Primary account flag named in generic help and refusals;
   * present only on agents that support project Agent Accounts.
   */
  readonly cliFlag?: string;
  /**
   * Command the host operator runs to sign this CLI in on the host
   * (`agy acp --login`, `claude auth login`).
   */
  readonly signInCommand?: string;
  /**
   * The model families offered in the run dialog and resolved by the server
   * (static fallback when the host does not report live `tool.models`).
   */
  readonly models: readonly AgentModelChoice[];
  /**
   * Additional model names accepted beside {@link models}' aliases and ids.
   */
  readonly modelPattern?: RegExp;
  /**
   * Whether runs keep a resumable conversation (bots' JSON runs and
   * prompt runs' sessions).
   */
  readonly sessions: boolean;
  /**
   * What a poke does to an in-flight tool call.
   */
  readonly poke: AgentPokeSemantics;
  /**
   * Which parser in `AgentTranscript` reads this agent's stdout log.
   */
  readonly transcript: AgentTranscriptParser;
}

/**
 * Pure per-account-kind facts: which agent it signs in, which environment
 * variable Bay injects it into, its account flag, and its
 * English description for project events.
 */
export interface AgentAccountKindSpec<
  TKind extends string = string,
  TAgent extends string = string,
> {
  readonly kind: TKind;
  readonly agent: TAgent;
  readonly env: string;
  readonly cliFlag: string;
  readonly eventDescription: string;
}

/**
 * Every agent CLI Lore supports, by Bay's adapter name.
 */
export const AGENT_SPECS = {
  claude: {
    id: "claude",
    name: "Claude",
    cliFlag: "--claude",
    signInCommand: "claude auth login",
    models: [
      { alias: "claude-haiku", model: "claude-haiku-5-5" },
      { alias: "claude-sonnet", model: "claude-sonnet-5-5" },
      { alias: "claude-opus", model: "claude-opus-5-5" },
      { alias: "claude-fable", model: "claude-fable-5-2" },
    ],
    modelPattern: /^(?:claude-|opus|sonnet|haiku|fable|default|best)/,
    sessions: true,
    poke: "waits",
    transcript: "claude",
  },
  copilot: {
    id: "copilot",
    name: "Copilot",
    cliFlag: "--copilot",
    models: [
      { alias: "auto", model: "auto" },
      // Copilot's own ids for Claude: dotted, never Claude Code's dashed
      // ones (#Q4882).
      { alias: "claude-opus", model: "claude-opus-5.5" },
      { alias: "claude-sonnet", model: "claude-sonnet-5.5" },
      { alias: "claude-haiku", model: "claude-haiku-5.5" },
      { alias: "mai-code-2-flash", model: "mai-code-2-flash" },
    ],
    // Any other model Copilot runs: a dotted Claude id, GPT, Gemini, MAI.
    modelPattern: /^(?:claude-[a-z]+-\d+(?:\.\d+)*$|gpt-|gemini-|mai-)/,
    // Over ACP's `session/load`, Bay keeping Copilot's own session id for
    // Lore's (#Q4649).
    sessions: true,
    poke: "interrupts",
    transcript: "acp",
  },
  antigravity: {
    id: "antigravity",
    name: "Antigravity",
    hostOnly: true,
    signInCommand: "agy acp --login",
    // Static fallback used only when a host does not report live `agy models`.
    models: [
      { alias: "gemini-4-neon", model: "gemini-4-neon-high" },
      { alias: "gemini-4-neon-xhigh", model: "gemini-4-neon-xhigh" },
      { alias: "gemini-4-neon-medium", model: "gemini-4-neon-medium" },
      { alias: "gemini-4-neon-low", model: "gemini-4-neon-low" },
      { alias: "gemini-4-carbon", model: "gemini-4-carbon-high" },
      { alias: "gemini-4-hydrogen", model: "gemini-4-hydrogen-high" },
      {
        alias: "gemini-pro-orchestrator-neon",
        model: "gemini-pro-orchestrator-neon",
      },
      { alias: "claude-opus-5-5-high", model: "claude-opus-5-5-high" },
      { alias: "claude-sonnet-5-5-high", model: "claude-sonnet-5-5-high" },
    ],
    modelPattern: /^(?:gemini-|claude-(?:opus|sonnet)-)/,
    sessions: true,
    // Verified live on `agy 1.5.27` (#Q4877): a mid-turn `session/prompt`
    // lets the active tool call finish and folds the poke into the reply.
    poke: "waits",
    transcript: "acp",
  },
  // OpenAI Codex, on a ChatGPT subscription signed in on the host (#Q6073).
  // Codex rewrites its login file as it refreshes, and one file must not
  // serve two machines, so no account of Lore's can hold it.
  codex: {
    id: "codex",
    name: "Codex",
    hostOnly: true,
    signInCommand: "codex-acp cli login --device-auth",
    // Static fallback used only when a host does not report its live models.
    models: [
      { alias: "gpt-astra", model: "gpt-6.3-astra" },
      { alias: "gpt-sol", model: "gpt-6.2-sol" },
      { alias: "gpt-terra", model: "gpt-6.1-terra" },
      { alias: "gpt-luna", model: "gpt-6-luna" },
    ],
    modelPattern: /^gpt-/,
    sessions: true,
    // Bay steers a poke into the running turn (`_session/steering`): read
    // after the tool call it is running, seen on codex-acp 2.16.1.
    poke: "waits",
    transcript: "acp",
  },
} as const satisfies Record<string, AgentSpec>;

export type AgentId = keyof typeof AGENT_SPECS;

/**
 * Every agent CLI Lore supports, by Bay's adapter name (#E201).
 */
export const AGENT_IDS = Object.keys(AGENT_SPECS) as [AgentId, ...AgentId[]];

export type AgentAccountAgent = {
  [K in AgentId]: (typeof AGENT_SPECS)[K] extends { cliFlag: string }
    ? K
    : never;
}[AgentId];

/**
 * The agent CLIs an account signs in (#E187): Claude Code and GitHub Copilot
 * CLI. Host-only agents (`antigravity`, `codex`) stay out of this list.
 */
export const AGENT_ACCOUNT_AGENTS = AGENT_IDS.filter(
  (id) => "cliFlag" in AGENT_SPECS[id],
) as [AgentAccountAgent, ...AgentAccountAgent[]];

/**
 * The agent CLI a job runs when none is named (or when a project has no
 * agent account, on a host that does not announce them).
 */
export const DEFAULT_AGENT: AgentAccountAgent = "claude";

/**
 * Every agent account kind Lore stores and seals: its owning agent, the
 * environment variable Bay passes it in (#Q4639), the CLI flag that adds it,
 * and its event description.
 */
export const AGENT_ACCOUNT_KIND_SPECS = {
  subscription: {
    kind: "subscription",
    agent: "claude",
    env: "CLAUDE_CODE_OAUTH_TOKEN",
    cliFlag: "--claude",
    eventDescription: "A Claude subscription token.",
  },
  api_key: {
    kind: "api_key",
    agent: "claude",
    env: "ANTHROPIC_API_KEY",
    cliFlag: "--api-key",
    eventDescription: "An Anthropic API key.",
  },
  github_token: {
    kind: "github_token",
    agent: "copilot",
    env: "COPILOT_GITHUB_TOKEN",
    cliFlag: "--copilot",
    eventDescription: "A GitHub token for Copilot.",
  },
} as const satisfies Record<
  string,
  AgentAccountKindSpec<string, AgentAccountAgent>
>;

export type AgentAccountKind = keyof typeof AGENT_ACCOUNT_KIND_SPECS;

/**
 * What an account holds: a subscription token from `claude setup-token` or
 * an Anthropic API key (Claude Code), or a fine-grained GitHub token with the
 * Copilot permission (Copilot CLI, #Q4648).
 */
export const AGENT_ACCOUNT_KINDS = Object.keys(AGENT_ACCOUNT_KIND_SPECS) as [
  AgentAccountKind,
  ...AgentAccountKind[],
];

/**
 * The model families per agent CLI, by Bay's adapter name (#Q4504). Derived
 * from {@link AGENT_SPECS}.
 */
export const AGENT_MODELS: Record<string, readonly AgentModelChoice[]> =
  Object.fromEntries(AGENT_IDS.map((id) => [id, AGENT_SPECS[id].models]));

/**
 * Looks up an agent spec by name without falling through to prototype keys.
 */
export const agentSpecOf = (
  agent: string | undefined,
): AgentSpec<AgentId> | undefined =>
  agent && Object.hasOwn(AGENT_SPECS, agent)
    ? AGENT_SPECS[agent as AgentId]
    : undefined;

/**
 * Looks up an account kind spec by name without falling through to prototype
 * keys.
 */
export const agentKindSpecOf = (
  kind: string | undefined,
): AgentAccountKindSpec<AgentAccountKind, AgentAccountAgent> | undefined =>
  kind && Object.hasOwn(AGENT_ACCOUNT_KIND_SPECS, kind)
    ? AGENT_ACCOUNT_KIND_SPECS[kind as AgentAccountKind]
    : undefined;

/**
 * Whether an agent CLI supports resumable sessions (bots' JSON runs
 * and prompt runs' sessions).
 */
export const agentSupportsSessions = (agent: string | undefined): boolean =>
  agentSpecOf(agent)?.sessions ?? false;

/**
 * Whether an agent CLI can power a project bot (#E202, #Q4891, #Q5418):
 * any CLI with resumable sessions (`sessions: true`), including host-signed-in
 * runners such as Antigravity (`agy acp`).
 */
export const agentSupportsChat = (agent: string | undefined): boolean =>
  Boolean(agentSpecOf(agent)?.sessions);

/**
 * How a running job of this agent responds to a poke; unknown or absent
 * agents default to {@link DEFAULT_AGENT}'s semantics (`waits`).
 */
export const agentPokeSemantics = (
  agent: string | undefined,
): AgentPokeSemantics => agentSpecOf(agent || DEFAULT_AGENT)?.poke ?? "waits";

/**
 * Whether a model belongs to an agent CLI (#Q4636, #Q4878): accepts any model
 * reported live by that host's inventory (`hostModels`), or any model in the
 * agent's static fallback list or pattern.
 */
export const modelBelongsTo = (
  agent: string,
  model: string,
  hostModels?: ReadonlyArray<{ id: string }>,
): boolean => {
  const spec = agentSpecOf(agent);
  if (!spec) return false;
  if (hostModels?.some((it) => it.id === model)) return true;
  return (
    spec.models.some((it) => it.alias === model || it.model === model) ||
    (spec.modelPattern?.test(model) ?? false)
  );
};
