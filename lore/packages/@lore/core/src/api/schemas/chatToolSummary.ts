import { AgentTranscript } from "./AgentTranscript.ts";

/**
 * Strips the `mcp__lore__` prefix Claude Code / Copilot CLI attach to Lore's
 * MCP tools so UI labels and trace summaries match the bare tool names
 * (#E202, #Q4894).
 */
export const stripMcpLorePrefix = (name: string): string =>
  name.startsWith("mcp__lore__") ? name.slice("mcp__lore__".length) : name;

/**
 * Host-local tool names normalized to canonical keys for EN/FR labels (#Q4894).
 */
export const HOST_TOOL_ALIASES: Record<string, string> = {
  read: "host_read",
  read_file: "host_read",
  view: "host_read",
  grep: "host_grep",
  glob: "host_glob",
  ls: "host_ls",
  list_dir: "host_ls",
  bash: "host_bash",
  shell: "host_bash",
  webfetch: "host_web_fetch",
  web_fetch: "host_web_fetch",
  websearch: "host_web_search",
  web_search: "host_web_search",
};

/**
 * Returns the canonical i18n lookup key for a tool name: strips `mcp__lore__`
 * and maps host-local source/shell tools (`Read`, `Grep`, `Glob`, `LS`, `Bash`,
 * `WebFetch`, `WebSearch`) to their shared label keys (#Q4894).
 */
export const normalizeChatToolName = (raw: string): string => {
  const clean = stripMcpLorePrefix(raw.trim());
  return HOST_TOOL_ALIASES[clean.toLowerCase()] ?? clean;
};

/**
 * The reference prefix of what each Lore write tool creates or updates
 * (#Q4611, moved to `@lore/core/schemas` in #Q4894).
 */
export const CHAT_TOOL_REFERENCES: Record<string, string> = {
  quest_create: "#Q",
  quest_comment_add: "#Q",
  quest_update: "#Q",
  quest_complete: "#Q",
  quest_accept: "#Q",
  quest_shelve: "#Q",
  quest_unshelve: "#Q",
  quest_hold: "#Q",
  quest_unhold: "#Q",
  quest_ready: "#Q",
  quest_draft: "#Q",
  quest_assign: "#Q",
  quest_unassign: "#Q",
  quest_reminder_set: "#Q",
  quest_objective_set: "#Q",
  quest_commit_add: "#Q",
  quest_usage_add: "#Q",
  quest_pull_request_add: "#Q",
  epic_create: "#E",
  epic_update: "#E",
  epic_set_status: "#E",
  epic_shelve: "#E",
  epic_unshelve: "#E",
  epic_pull_request_add: "#E",
  folio_create: "#F",
  folio_update: "#F",
  folio_revert: "#F",
  feedback_accept: "#P",
  feedback_reject: "#P",
  memory_update: "#F",
};

/**
 * Summarizes a tool call for the chat trace line (#Q4611, #Q4894):
 * - For Lore write tools in {@link CHAT_TOOL_REFERENCES}: returns `#Q12`,
 *   `#E3`, `#F7`, or `#P4` read from the JSON result or input.
 * - For host-local tools (`Read`, `Grep`, `Glob`, `Bash`, etc.): returns the
 *   short detail from {@link AgentTranscript.detailOf} (path, pattern, command).
 */
export const summarizeChatToolCall = (call: {
  name: string;
  input?: Record<string, unknown>;
  content?: string;
}): string | undefined => {
  const clean = stripMcpLorePrefix(call.name);
  const prefix = CHAT_TOOL_REFERENCES[clean];
  if (prefix) {
    let result: Record<string, unknown> = {};
    if (call.content) {
      try {
        const parsed = JSON.parse(call.content);
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          result = parsed as Record<string, unknown>;
        }
      } catch {
        // Plain-text or truncated result: fall back to input below.
      }
    }
    const key = prefix === "#E" ? "number" : "shortId";
    const value = [result[key], call.input?.[key]].find(
      (it): it is number =>
        typeof it === "number" && Number.isInteger(it) && it > 0,
    );
    return value === undefined ? undefined : `${prefix}${String(value)}`;
  }
  if (HOST_TOOL_ALIASES[clean.toLowerCase()]) {
    return AgentTranscript.detailOf(call.input);
  }
  return undefined;
};
