import type { ChatMessageResource } from "@lore/chat/schemas";

export interface TouchedFileEntry {
  key: string;
  stepId?: string;
  /**
   * Full normalized path with workspace prefix and `#L...` range removed.
   */
  path: string;
  /**
   * File basename, always rendered without right-edge clipping.
   */
  basename: string;
  /**
   * Shortened directory path rendered muted beside/under the basename.
   */
  dir?: string;
  kind: "read" | "edit";
}

const INTERNAL_PATH_SEGMENT_RE =
  /(?:^|\/)\.(?:gemini|claude|codex|copilot|system_generated)(?:\/|$)/i;

const TMP_PATH_RE =
  /^(?:\/private)?\/(?:var\/)?tmp(?:\/|$)|^[a-z]:\/(?:windows\/temp|users\/[^/]+\/appdata\/local\/temp)(?:\/|$)/i;

const BAY_WORKSPACE_PREFIX_RE =
  /^(?:\/(?:home|Users)\/[^/]+|[a-z]:\/Users\/[^/]+)\/bay-jobs\/[^/]+\/[^/]+\//i;

const LINE_RANGE_SUFFIX_RE = /#L\d+(?:-L?\d+)?$/i;

const GLOB_CHARS_RE = /[*?{}[\]]/;

const KNOWN_EXTENSIONLESS_FILES = new Set([
  "makefile",
  "dockerfile",
  "containerfile",
  "caddyfile",
  "procfile",
  "gemfile",
  "rakefile",
  "justfile",
  "brewfile",
  "vagrantfile",
  "jenkinsfile",
  "license",
  "readme",
  "changelog",
  "authors",
  "notice",
]);

/**
 * Returns `true` when `target` is an agent-harness/runtime internal path
 * (`.gemini`, `.claude`, `.codex`, `.copilot`, `.system_generated`, `/tmp`,
 * etc.) that should be hidden from the inspector's Touched > Files list
 * (#Q5699).
 */
export const isInternalHarnessPath = (normalizedPath: string): boolean => {
  return (
    INTERNAL_PATH_SEGMENT_RE.test(normalizedPath) ||
    TMP_PATH_RE.test(normalizedPath)
  );
};

/**
 * Normalizes a raw `read`/`edit` trace target into a clean workspace-relative
 * file path, or returns `undefined` when the target is an internal harness
 * path or a non-file search/glob expression (#Q5699).
 */
export const normalizeTouchedFilePath = (
  rawTarget: string,
  workspace?: string,
): string | undefined => {
  const trimmed = rawTarget.trim();
  if (!trimmed) return undefined;

  // Reject URLs and grep/glob search descriptions emitted by
  // `extractTraceTarget` (`<pattern> in <path>`), while allowing real file
  // paths whose filename happens to contain `" in "` (e.g. `docs/sign in.md`).
  if (/^https?:\/\//i.test(trimmed)) {
    return undefined;
  }
  const inIdx = trimmed.indexOf(" in ");
  if (inIdx !== -1) {
    const beforeIn = trimmed.slice(0, inIdx);
    const afterIn = trimmed.slice(inIdx + 4);
    const looksLikeSpacedFilename =
      /[\\/]/.test(beforeIn) &&
      !/[\\/]/.test(afterIn) &&
      /\.[^./\s]+(?:#L\d+(?:-L?\d+)?)?$/i.test(afterIn);
    if (!looksLikeSpacedFilename) {
      return undefined;
    }
  }

  let normalized = trimmed.replace(/\\/g, "/");
  normalized = normalized.replace(LINE_RANGE_SUFFIX_RE, "");
  if (!normalized || normalized.endsWith("/")) {
    return undefined;
  }

  // Filter internal harness/runtime state before stripping any workspace prefix.
  if (isInternalHarnessPath(normalized)) {
    return undefined;
  }

  // Reject glob patterns (`**/*.ts`, `src/*.tsx`, etc.).
  if (GLOB_CHARS_RE.test(normalized)) {
    return undefined;
  }

  // Strip explicit workspace prefix or standard Bay job workspace root.
  normalized = stripWorkspacePrefix(normalized, workspace);
  normalized = normalized.replace(/^(?:\.\/)+/, "");
  if (!normalized || normalized.endsWith("/")) {
    return undefined;
  }

  // Re-check internal segments in case a relative `.gemini/...` path was passed.
  if (isInternalHarnessPath(normalized)) {
    return undefined;
  }

  // Reject bare search terms that have no path separator and don't look like a
  // filename (no extension and not a known extensionless filename).
  const hasSlash = normalized.includes("/");
  const base = hasSlash
    ? normalized.slice(normalized.lastIndexOf("/") + 1)
    : normalized;
  if (!base || base === "." || base === "..") {
    return undefined;
  }
  if (!hasSlash) {
    const looksLikeFile =
      /\.[^./\s]+$/.test(base) ||
      KNOWN_EXTENSIONLESS_FILES.has(base.toLowerCase());
    if (!looksLikeFile) {
      return undefined;
    }
  }

  return normalized;
};

/**
 * Splits a normalized file path into its visible `basename` and a compact
 * shortened `dir` label suitable for a ~260 px inspector column (#Q5699).
 */
export const formatTouchedFileDisplay = (
  normalizedPath: string,
): { basename: string; dir?: string } => {
  const segments = normalizedPath.split("/").filter(Boolean);
  if (segments.length === 0) {
    return { basename: normalizedPath };
  }
  const basename = segments[segments.length - 1]!;
  const dirSegments = segments.slice(0, -1);
  if (dirSegments.length === 0) {
    return { basename };
  }
  const fullDir = dirSegments.join("/");
  if (dirSegments.length <= 2 || fullDir.length <= 28) {
    return { basename, dir: fullDir };
  }
  return {
    basename,
    dir: `…/${dirSegments.slice(-2).join("/")}`,
  };
};

/**
 * Collects, filters, normalizes, deduplicates, and sorts touched files from
 * session messages: edited files come first, then read-only files (#Q5699).
 */
export const collectTouchedFiles = (
  messages: ChatMessageResource[],
  workspace?: string,
): TouchedFileEntry[] => {
  const byPath = new Map<string, TouchedFileEntry>();
  const order: string[] = [];

  for (const msg of messages) {
    for (const step of msg.agentRun?.tools ?? []) {
      if ((step.kind !== "read" && step.kind !== "edit") || !step.target) {
        continue;
      }
      const path = normalizeTouchedFilePath(step.target, workspace);
      if (!path) continue;

      const existing = byPath.get(path);
      if (!existing) {
        const { basename, dir } = formatTouchedFileDisplay(path);
        byPath.set(path, {
          key: step.id ?? `${step.kind}:${path}`,
          stepId: step.id,
          path,
          basename,
          ...(dir ? { dir } : {}),
          kind: step.kind,
        });
        order.push(path);
        continue;
      }

      if (step.kind === "edit" && existing.kind !== "edit") {
        existing.kind = "edit";
        if (step.id) {
          existing.stepId = step.id;
          existing.key = step.id;
        }
      } else if (!existing.stepId && step.id) {
        existing.stepId = step.id;
        existing.key = step.id;
      }
    }
  }

  const edited: TouchedFileEntry[] = [];
  const read: TouchedFileEntry[] = [];
  for (const path of order) {
    const entry = byPath.get(path)!;
    if (entry.kind === "edit") {
      edited.push(entry);
    } else {
      read.push(entry);
    }
  }
  return [...edited, ...read];
};

const stripWorkspacePrefix = (path: string, workspace?: string): string => {
  let current = path;
  const normalizedWs = workspace
    ?.trim()
    .replace(/\\/g, "/")
    .replace(/\/+$/, "");

  // 1. Exact absolute workspace prefix match first.
  if (
    normalizedWs &&
    (normalizedWs.startsWith("/") || /^[a-z]:\//i.test(normalizedWs)) &&
    current.startsWith(`${normalizedWs}/`)
  ) {
    return current.slice(normalizedWs.length + 1);
  }

  // 2. Standard Bay job workspace root before any short-name fallback, so a
  // short workspace slug like `"lore"` never strips a matching repo folder.
  if (BAY_WORKSPACE_PREFIX_RE.test(current)) {
    return current.replace(BAY_WORKSPACE_PREFIX_RE, "");
  }

  // 3. Fallback for custom absolute roots containing `/<workspace>/`.
  if (normalizedWs && (current.startsWith("/") || /^[a-z]:\//i.test(current))) {
    const marker = `/${normalizedWs}/`;
    const idx = current.indexOf(marker);
    if (idx !== -1) {
      return current.slice(idx + marker.length);
    }
  }

  return current;
};
