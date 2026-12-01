/*
 * Browser-loadable (#Q4504): the run dialog lists these, and the server
 * resolves the same aliases, so a new model version is one edit here.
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
 * The model families per agent CLI, by Bay's adapter name (#Q4504). An agent
 * CLI with no list here offers no model select: its runs take its own
 * default model. Claude Code and GitHub Copilot CLI (#Q4648) since Gemini CLI
 * went (#Q4636). Copilot's list holds `auto` (Copilot picks the model, as
 * its own default does) and the ids a real run showed (#Q4645), nothing
 * guessed: it prints no list, and a plan or an organization narrows it.
 */
export const AGENT_MODELS: Record<string, readonly AgentModelChoice[]> = {
  claude: [
    { alias: "claude-haiku", model: "claude-haiku-5-5" },
    { alias: "claude-sonnet", model: "claude-sonnet-5-5" },
    { alias: "claude-opus", model: "claude-opus-5-5" },
    { alias: "claude-fable", model: "claude-fable-5-2" },
  ],
  copilot: [
    { alias: "auto", model: "auto" },
    { alias: "mai-code-2-flash", model: "mai-code-2-flash" },
  ],
};

/**
 * The names each agent CLI takes as a model beside its families' ids and
 * aliases: Claude Code's own short aliases.
 */
const AGENT_MODEL_PATTERNS: Record<string, RegExp> = {
  claude: /^(?:claude-|opus|sonnet|haiku|fable|default|best)/,
};

/**
 * Whether a model belongs to an agent CLI (#Q4636): a run's model is the
 * account's agent's, and a stored model of another agent fails the job at
 * start rather than reaching a CLI that would refuse it.
 */
export const modelBelongsTo = (agent: string, model: string): boolean =>
  (AGENT_MODELS[agent] ?? []).some(
    (it) => it.alias === model || it.model === model,
  ) ||
  (AGENT_MODEL_PATTERNS[agent]?.test(model) ?? false);
