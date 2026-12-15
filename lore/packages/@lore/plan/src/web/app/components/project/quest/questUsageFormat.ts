import type { QuestUsageEntry } from "../../../../../api/schemas/questUsageEntrySchema.ts";

/**
 * The words a usage entry is named by on the rail (#Q5138): a Claude model
 * by its family ("Opus"), any other agent by its own name ("Copilot").
 */
export const usageLabel = (
  entry: Pick<QuestUsageEntry, "agent" | "model">,
): string => {
  const model = entry.model?.toLowerCase() ?? "";
  for (const family of ["opus", "sonnet", "haiku", "fable", "mythos"]) {
    if (model.includes(family)) {
      return family[0]!.toUpperCase() + family.slice(1);
    }
  }
  return USAGE_AGENT_NAMES[entry.agent] ?? entry.agent;
};

/**
 * The known agent ids, as their makers spell them.
 */
export const USAGE_AGENT_NAMES: Record<string, string> = {
  claude: "Claude",
  copilot: "Copilot",
  antigravity: "Antigravity",
  "gemini-cli": "Gemini CLI",
  codex: "Codex",
};

/**
 * A token count, short: 980, 12k, 1.2M.
 */
export const formatTokens = (value: number): string => {
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}M`;
  if (value >= 10_000) return `${Math.round(value / 1000)}k`;
  if (value >= 1000) return `${(value / 1000).toFixed(1)}k`;
  return String(value);
};
