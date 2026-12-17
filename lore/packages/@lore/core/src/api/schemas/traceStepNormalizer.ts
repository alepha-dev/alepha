import { stripMcpLorePrefix } from "./chatToolSummary.ts";

/**
 * Typed step kinds for the Lore Bot and Lore Chat trace (#E223, #F1611).
 */
export const TRACE_STEP_KINDS = [
  "read",
  "shell",
  "mcp",
  "edit",
  "other",
] as const;

export type TraceStepKind = (typeof TRACE_STEP_KINDS)[number];

/** Maximum length of a step's `target` string (#F1611). */
export const TRACE_STEP_TARGET_MAX = 200;

/** Maximum character length of a single step's `preview` (#F1611). */
export const TRACE_STEP_PREVIEW_MAX = 1000;

/** Maximum UTF-8 byte budget for all step previews on one message (#F1611). */
export const TRACE_STEP_MESSAGE_PREVIEW_BUDGET = 16 * 1024;

export interface NormalizedTraceStep {
  kind: TraceStepKind;
  target?: string;
  preview?: string;
  previewTruncated?: boolean;
}

const CLAUDE_READ_TOOLS = new Set(["Read", "Glob", "Grep", "LS"]);
const CLAUDE_SHELL_TOOLS = new Set(["Bash", "BashOutput", "KillShell"]);
const CLAUDE_EDIT_TOOLS = new Set([
  "Edit",
  "MultiEdit",
  "Write",
  "NotebookEdit",
]);

const FALLBACK_READ_TOOLS = new Set([
  "read",
  "read_file",
  "view",
  "view_file",
  "glob",
  "grep",
  "grep_search",
  "find_by_name",
  "ls",
  "list_dir",
]);
const FALLBACK_SHELL_TOOLS = new Set([
  "bash",
  "bashoutput",
  "killshell",
  "shell",
  "run_command",
]);
const FALLBACK_EDIT_TOOLS = new Set([
  "edit",
  "edit_file",
  "multiedit",
  "multi_edit",
  "write",
  "write_file",
  "write_to_file",
  "replace_file_content",
  "notebookedit",
]);

const LORE_MCP_TOOL_PREFIX =
  /^(?:lore[\s._-]|(?:quest|folio|epic|release|feedback|error|prompt|chat|project|requirement|usecase|persona|monitor|deploy|stack|machine|account|job|dashboard|artifact|directory|memory|criterion|area|sigil|workflow|insights|repo|github|event|subscription|channel|inbox|threshold|host|agent|pull_request|landing|app_instance)_)/i;

const utf8Encoder = new TextEncoder();

const utf8ByteLength = (text: string): number =>
  utf8Encoder.encode(text).length;

const capText = (text: string, max: number): string => {
  const single = text.replace(/\s+/g, " ").trim();
  if (!single) return "";
  return single.length > max ? `${single.slice(0, max - 3)}...` : single;
};

/**
 * Extracts readable text from a tool result payload. Non-text blocks (images,
 * documents) are represented as `[image]` / `[<type>]` rather than base64
 * (#F1611, #Q4323).
 */
export const traceContentText = (content: unknown): string => {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((it) => {
        if (!it || typeof it !== "object") return JSON.stringify(it);
        const block = it as { type?: unknown; text?: unknown };
        if (typeof block.text === "string") return block.text;
        if (typeof block.type === "string") return `[${block.type}]`;
        return JSON.stringify(it);
      })
      .join("\n");
  }
  return content === undefined ? "" : JSON.stringify(content);
};

/**
 * Classifies a tool call from Claude Code `stream-json` or ACP into one of the
 * five #F1611 step kinds (`read`, `shell`, `mcp`, `edit`, `other`).
 */
export const classifyTraceStep = (options: {
  format: "claude" | "acp";
  name: string;
  acpKind?: string;
}): TraceStepKind => {
  const rawName = options.name.trim();
  if (options.format === "claude") {
    if (CLAUDE_READ_TOOLS.has(rawName)) return "read";
    if (CLAUDE_SHELL_TOOLS.has(rawName)) return "shell";
    if (CLAUDE_EDIT_TOOLS.has(rawName)) return "edit";
    if (rawName.startsWith("mcp__")) return "mcp";
    return "other";
  }

  // ACP (Copilot, Antigravity): MCP tools first, then ACP `kind`, then fallback by name.
  if (
    rawName.startsWith("mcp__") ||
    stripMcpLorePrefix(rawName) !== rawName ||
    LORE_MCP_TOOL_PREFIX.test(rawName)
  ) {
    return "mcp";
  }

  const acpKind = options.acpKind?.trim().toLowerCase();
  if (acpKind === "read" || acpKind === "search") return "read";
  if (acpKind === "execute") return "shell";
  if (acpKind === "edit" || acpKind === "delete" || acpKind === "move") {
    return "edit";
  }
  if (acpKind && acpKind !== "other") return "other";

  const lower = rawName.toLowerCase();
  if (FALLBACK_READ_TOOLS.has(lower)) return "read";
  if (FALLBACK_SHELL_TOOLS.has(lower)) return "shell";
  if (FALLBACK_EDIT_TOOLS.has(lower)) return "edit";
  return "other";
};

const firstNonEmptyString = (
  record: Record<string, unknown>,
  keys: string[],
): string | undefined => {
  for (const key of keys) {
    const value = record[key];
    if (typeof value === "string" && value.trim()) {
      return value.trim();
    }
  }
  return undefined;
};

const positiveInt = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isInteger(value) && value > 0
    ? value
    : undefined;

const lineRangeSuffix = (record: Record<string, unknown>): string => {
  const offset = positiveInt(record.offset);
  if (offset !== undefined) {
    const limit = positiveInt(record.limit);
    return limit !== undefined && limit > 1
      ? `#L${offset}-${offset + limit - 1}`
      : `#L${offset}`;
  }
  const start =
    positiveInt(record.start_line) ??
    positiveInt(record.startLine) ??
    positiveInt(record.StartLine) ??
    positiveInt(record.line_start);
  const end =
    positiveInt(record.end_line) ??
    positiveInt(record.endLine) ??
    positiveInt(record.EndLine) ??
    positiveInt(record.line_end);
  if (start !== undefined) {
    return end !== undefined && end >= start
      ? `#L${start}-${end}`
      : `#L${start}`;
  }
  if (Array.isArray(record.view_range) && record.view_range.length >= 2) {
    const a = positiveInt(record.view_range[0]);
    const b = positiveInt(record.view_range[1]);
    if (a !== undefined) {
      return b !== undefined && b >= a ? `#L${a}-${b}` : `#L${a}`;
    }
  }
  return "";
};

const detailFromInput = (
  input: Record<string, unknown> | undefined,
): string | undefined => {
  if (!input) return undefined;
  for (const key of [
    "command",
    "CommandLine",
    "file_path",
    "path",
    "Path",
    "pattern",
    "Pattern",
    "url",
    "query",
    "Query",
    "description",
  ]) {
    const value = input[key];
    if (typeof value === "string" && value.trim()) {
      return capText(value, TRACE_STEP_TARGET_MAX);
    }
  }
  const first = Object.entries(input).find(
    ([, value]) => typeof value === "string" || typeof value === "number",
  );
  return first
    ? capText(`${first[0]}: ${String(first[1])}`, TRACE_STEP_TARGET_MAX)
    : undefined;
};

const formatMcpLabel = (rawName: string): string => {
  const trimmed = rawName.trim();
  if (trimmed.startsWith("mcp__")) {
    const rest = trimmed.slice("mcp__".length);
    const sep = rest.indexOf("__");
    if (sep > 0) {
      return `${rest.slice(0, sep)}.${rest.slice(sep + 2)}`;
    }
    return rest;
  }
  if (/^lore[\s-]+/i.test(trimmed)) {
    const rest = trimmed.replace(/^lore[\s-]+/i, "").replace(/\s+/g, "_");
    return `lore.${rest}`;
  }
  return stripMcpLorePrefix(trimmed);
};

/**
 * Computes the bounded `target` string (≤ 200 chars) for a trace step (#F1611):
 * - `read` / `edit`: file path with `#Lstart-end` when a line range is present
 *   (or pattern/query for Glob/Grep).
 * - `shell`: first line of the command.
 * - `mcp`: `server.tool` plus its main argument.
 * - `other`: first short input detail.
 */
export const extractTraceTarget = (options: {
  kind: TraceStepKind;
  name: string;
  input?: Record<string, unknown>;
  title?: string;
}): string | undefined => {
  const { kind, name, input, title } = options;

  if (kind === "read" || kind === "edit") {
    if (input) {
      const path = firstNonEmptyString(input, [
        "file_path",
        "path",
        "Path",
        "TargetFile",
        "AbsolutePath",
        "DirectoryPath",
        "SearchPath",
      ]);
      const pattern = firstNonEmptyString(input, [
        "pattern",
        "Pattern",
        "query",
        "Query",
      ]);
      if (path) {
        const range = lineRangeSuffix(input);
        const combined = pattern ? `${pattern} in ${path}` : `${path}${range}`;
        return capText(combined, TRACE_STEP_TARGET_MAX) || undefined;
      }
      if (pattern) {
        return capText(pattern, TRACE_STEP_TARGET_MAX) || undefined;
      }
    }
    return title && title !== name
      ? capText(title, TRACE_STEP_TARGET_MAX) || undefined
      : undefined;
  }

  if (kind === "shell") {
    const rawCmd =
      (input
        ? firstNonEmptyString(input, ["command", "CommandLine", "cmd"])
        : undefined) ?? (title && title !== name ? title : undefined);
    if (!rawCmd) return undefined;
    const firstLine =
      rawCmd
        .split(/\r?\n/)
        .map((line) => line.trim())
        .find((line) => line.length > 0) ?? rawCmd;
    return capText(firstLine, TRACE_STEP_TARGET_MAX) || undefined;
  }

  if (kind === "mcp") {
    const label = formatMcpLabel(name);
    const detail = detailFromInput(input);
    const combined = detail ? `${label} ${detail}` : label;
    return capText(combined, TRACE_STEP_TARGET_MAX) || undefined;
  }

  return (
    detailFromInput(input) ??
    (title && title !== name
      ? capText(title, TRACE_STEP_TARGET_MAX) || undefined
      : undefined)
  );
};

/**
 * Builds a bounded preview (≤ 1,000 chars) from a tool result (#F1611):
 * head for `read` / `mcp` / `edit` / `other`, tail for `shell`, and `[image]`
 * for image blocks.
 */
export const buildTracePreview = (
  kind: TraceStepKind,
  content: unknown,
): { preview?: string; previewTruncated?: boolean } => {
  const raw = traceContentText(content).trimEnd();
  if (!raw.trim()) return {};
  if (raw.length <= TRACE_STEP_PREVIEW_MAX) {
    return { preview: raw };
  }
  const preview =
    kind === "shell"
      ? raw.slice(-TRACE_STEP_PREVIEW_MAX)
      : raw.slice(0, TRACE_STEP_PREVIEW_MAX);
  return { preview, previewTruncated: true };
};

/**
 * Normalizes a Claude `stream-json` or ACP tool call + optional result into
 * the #F1611 step fields (`kind`, `target`, `preview`, `previewTruncated`).
 */
export const normalizeTraceStep = (options: {
  format: "claude" | "acp";
  name: string;
  acpKind?: string;
  title?: string;
  input?: Record<string, unknown>;
  result?: unknown;
}): NormalizedTraceStep => {
  const kind = classifyTraceStep({
    format: options.format,
    name: options.name,
    acpKind: options.acpKind,
  });
  const target = extractTraceTarget({
    kind,
    name: options.name,
    input: options.input,
    title: options.title,
  });
  const preview =
    options.result !== undefined ? buildTracePreview(kind, options.result) : {};
  return {
    kind,
    ...(target ? { target } : {}),
    ...(preview.preview !== undefined ? { preview: preview.preview } : {}),
    ...(preview.previewTruncated ? { previewTruncated: true } : {}),
  };
};

/**
 * Enforces the 16 KB per-message preview budget (#F1611). Once the cumulative
 * UTF-8 byte length of previews would exceed `budgetBytes`, that step and all
 * later steps keep every other field but omit `preview` and `previewTruncated`.
 */
export const applyTracePreviewBudget = <
  T extends { preview?: string; previewTruncated?: boolean },
>(
  steps: T[],
  budgetBytes: number = TRACE_STEP_MESSAGE_PREVIEW_BUDGET,
): T[] => {
  let used = 0;
  let exceeded = false;
  return steps.map((step) => {
    if (step.preview === undefined) return step;
    if (exceeded) {
      const { preview: _p, previewTruncated: _t, ...rest } = step;
      return rest as T;
    }
    const bytes = utf8ByteLength(step.preview);
    if (used + bytes > budgetBytes) {
      exceeded = true;
      const { preview: _p, previewTruncated: _t, ...rest } = step;
      return rest as T;
    }
    used += bytes;
    return step;
  });
};
