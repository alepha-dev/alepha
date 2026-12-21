import { normalizeChatToolName } from "@lore/core/schemas";

/**
 * The kind of thing a tool works on, as its name says.
 */
export type ToolKind =
  | "quest"
  | "epic"
  | "folio"
  | "release"
  | "feedback"
  | "project"
  | "search"
  | "file"
  | "command"
  | "other";

export interface ToolTraceSummary {
  /**
   * Kinds read, with how many calls, in the order first used.
   */
  read: Array<{ kind: ToolKind; count: number }>;
  /**
   * Kinds written (created, updated, completed, commented), the same way.
   */
  changed: Array<{ kind: ToolKind; count: number }>;
  /**
   * Commands run: an agent job's shell steps, and `host_bash`.
   */
  ran: number;
  /**
   * Files an agent job's edit steps wrote, each path once.
   */
  edited: number;
  /**
   * Lines those edits added and removed, as their cards count them.
   */
  added: number;
  removed: number;
}

/**
 * One call as the summary reads it: a job's step carries its `kind` and
 * its card (`AiChatToolStep.card`), a chat room's tool its name only.
 */
export interface ToolTraceCall {
  name: string;
  state: string;
  kind?: string;
  card?: unknown;
}

/**
 * What an agent's tool calls touched, for the one-line summary over its
 * answer ("Read 6 quests, 1 folio"). A call names its tool only, so the
 * summary counts calls, by the kind of thing the tool's name says, split
 * into reads and writes.
 */
export class ToolTrace {
  protected readonly write =
    /(create|update|complete|delete|remove|accept|_add|_set)/i;

  /**
   * The kind of thing a tool works on, read from its name: `quest_list`,
   * `getEpicRefs`, `folio_search`. The first match wins, so `folio_search`
   * is a folio and not a search.
   */
  public kind(rawName: string): ToolKind {
    const normalized = normalizeChatToolName(rawName);
    const lower = normalized.toLowerCase();
    if (lower === "host_read" || lower === "host_glob" || lower === "host_ls") {
      return "file";
    }
    if (lower === "host_bash") return "command";
    if (lower === "host_grep" || lower === "host_web_search") return "search";
    if (lower.includes("quest")) return "quest";
    if (lower.includes("epic")) return "epic";
    if (lower.includes("folio")) return "folio";
    // An agent's memory is a folio (#Q4612).
    if (lower.startsWith("memory")) return "folio";
    if (lower.includes("release")) return "release";
    if (lower.includes("feedback")) return "feedback";
    if (lower.startsWith("project")) return "project";
    if (lower.includes("search")) return "search";
    return "other";
  }

  /**
   * Count the calls of a run by kind, reads and writes apart, with the
   * commands run and the files edited counted on their own, as a job's
   * trace says them ("Edited 3 files, ran 1 command", #Q5800). A failed or
   * denied call is left out: it touched nothing.
   */
  public summarize(tools: ReadonlyArray<ToolTraceCall>): ToolTraceSummary {
    const read = new Map<ToolKind, number>();
    const changed = new Map<ToolKind, number>();
    const editedPaths = new Set<string>();
    let ran = 0;
    // A step whose card is past the message's budget still edited a file.
    let editsWithoutCard = 0;
    let added = 0;
    let removed = 0;
    for (const tool of tools) {
      if (tool.state !== "done") continue;
      // Reading or stopping a background shell runs nothing new.
      if (tool.name === "BashOutput" || tool.name === "KillShell") continue;
      if (tool.kind === "shell" || this.kind(tool.name) === "command") {
        ran += 1;
        continue;
      }
      if (tool.kind === "edit") {
        const card = this.editCard(tool.card);
        if (card) {
          editedPaths.add(card.path);
          added += card.added;
          removed += card.removed;
        } else {
          editsWithoutCard += 1;
        }
        continue;
      }
      const kind =
        tool.kind === "read"
          ? tool.name === "Grep" || tool.name === "Glob"
            ? "search"
            : "file"
          : this.kind(tool.name);
      const into =
        tool.kind !== "read" && this.write.test(tool.name) ? changed : read;
      into.set(kind, (into.get(kind) ?? 0) + 1);
    }
    const list = (counts: Map<ToolKind, number>) =>
      [...counts].map(([kind, count]) => ({ kind, count }));
    return {
      read: list(read),
      changed: list(changed),
      ran,
      edited: editedPaths.size + editsWithoutCard,
      added,
      removed,
    };
  }

  /**
   * The step's card when it is an edit's (`TraceEditCard`), read loosely:
   * the trace hands it over as `unknown`.
   */
  protected editCard(
    card: unknown,
  ): { path: string; added: number; removed: number } | undefined {
    if (!card || typeof card !== "object") return undefined;
    const value = card as Record<string, unknown>;
    if (value.type !== "edit" || typeof value.path !== "string") {
      return undefined;
    }
    return {
      path: value.path,
      added: typeof value.added === "number" ? value.added : 0,
      removed: typeof value.removed === "number" ? value.removed : 0,
    };
  }
}
