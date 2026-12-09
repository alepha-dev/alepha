/*
 * Browser-loadable (#Q4666, epic #E189): the single table of agent CLIs and
 * their account kinds that Lore knows, mirrored against Bay's
 * `bay/cmd/bay/adapters.go`. Both `@lore/core` and `@lore/prompts` (api and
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
export type AgentTranscriptParser = "claude" | "copilot";

/**
 * Pure per-agent facts shared by Lore's server and web UI.
 */
export interface AgentSpec<TAgent extends string = string> {
  /**
   * Bay's adapter name (`claude`, `copilot`).
   */
  readonly id: TAgent;
  /**
   * The agent's name in English, for server-side refusal messages.
   */
  readonly name: string;
  /**
   * Primary `lore agent account add` flag named in generic help and refusals.
   */
  readonly cliFlag: string;
  /**
   * The model families offered in the run dialog and resolved by the server.
   */
  readonly models: readonly AgentModelChoice[];
  /**
   * Additional model names accepted beside {@link models}' aliases and ids.
   */
  readonly modelPattern?: RegExp;
  /**
   * Whether runs keep a resumable conversation (chat agents' JSON runs and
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
 * variable Bay injects it into, its `lore agent account add` flag, and its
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
    transcript: "copilot",
  },
} as const satisfies Record<string, AgentSpec>;

export type AgentAccountAgent = keyof typeof AGENT_SPECS;

/**
 * The agent CLIs an account signs in (#E187): Claude Code, and GitHub
 * Copilot CLI since #E188.
 */
export const AGENT_ACCOUNT_AGENTS = Object.keys(AGENT_SPECS) as [
  AgentAccountAgent,
  ...AgentAccountAgent[],
];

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
  Object.fromEntries(
    AGENT_ACCOUNT_AGENTS.map((id) => [id, AGENT_SPECS[id].models]),
  );

/**
 * Looks up an agent spec by name without falling through to prototype keys.
 */
export const agentSpecOf = (
  agent: string | undefined,
): AgentSpec<AgentAccountAgent> | undefined =>
  agent && Object.hasOwn(AGENT_SPECS, agent)
    ? AGENT_SPECS[agent as AgentAccountAgent]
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
 * Whether an agent CLI supports resumable sessions (chat agents' JSON runs
 * and prompt runs' sessions).
 */
export const agentSupportsSessions = (agent: string | undefined): boolean =>
  agentSpecOf(agent)?.sessions ?? false;

/**
 * How a running job of this agent responds to a poke; unknown or absent
 * agents default to {@link DEFAULT_AGENT}'s semantics (`waits`).
 */
export const agentPokeSemantics = (
  agent: string | undefined,
): AgentPokeSemantics => agentSpecOf(agent || DEFAULT_AGENT)?.poke ?? "waits";

/**
 * Whether a model belongs to an agent CLI (#Q4636): a run's model is the
 * account's agent's, and a stored model of another agent fails the job at
 * start rather than reaching a CLI that would refuse it.
 */
export const modelBelongsTo = (agent: string, model: string): boolean => {
  const spec = agentSpecOf(agent);
  if (!spec) return false;
  return (
    spec.models.some((it) => it.alias === model || it.model === model) ||
    (spec.modelPattern?.test(model) ?? false)
  );
};
