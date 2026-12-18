import type { ElementReferenceRegistry } from "@lore/core/web";
import { createContext, useContext } from "react";

import type { UseCaseStatus } from "../../../../api/schemas/useCaseStatusSchema.ts";

/**
 * Maximum nesting depth when unfolding cited use cases in place (#Q5270).
 */
export const MAX_SCENARIO_REF_DEPTH = 3;

/**
 * Text colour for each use case status icon inside a closed reference chip.
 */
export const USE_CASE_STATUS_ICON_COLOR: Record<UseCaseStatus, string> = {
  draft: "text-muted-foreground",
  ready: "text-blue-600 dark:text-blue-400",
  validated: "text-emerald-600 dark:text-emerald-400",
  deprecated: "text-amber-600 dark:text-amber-400",
};

export type ScenarioStepToken =
  | { kind: "text"; text: string }
  | { kind: "ref"; number: number; leading: string; trailing: string };

const USE_CASE_REF_RE = /\[\[#U(\d+)(?:\|[^\]]*)?\]\]/gi;
const LEADING_PUNCT_RE = /([([{«"'\u2018\u201C]+)$/;
const TRAILING_PUNCT_RE = /^([)\]}»"'\u2019\u201D,.;:!?]+)/;

/**
 * Split a step or alternative sentence into plain text runs and `[[#U<n>]]`
 * reference tokens, attaching immediately adjacent brackets/punctuation to
 * each token so a chip never separates from its surrounding `(` or `),`.
 */
export const parseScenarioStepTokens = (text: string): ScenarioStepToken[] => {
  const tokens: ScenarioStepToken[] = [];
  let cursor = 0;

  for (const match of text.matchAll(USE_CASE_REF_RE)) {
    const start = match.index ?? 0;
    const end = start + match[0].length;
    const number = Number(match[1]);

    let before = text.slice(cursor, start);
    let leading = "";
    const leadMatch = LEADING_PUNCT_RE.exec(before);
    if (leadMatch) {
      leading = leadMatch[1];
      before = before.slice(0, before.length - leading.length);
    }
    if (before) {
      tokens.push({ kind: "text", text: before });
    }

    const after = text.slice(end);
    let trailing = "";
    const trailMatch = TRAILING_PUNCT_RE.exec(after);
    if (trailMatch) {
      trailing = trailMatch[1];
    }

    tokens.push({ kind: "ref", number, leading, trailing });
    cursor = end + trailing.length;
  }

  if (cursor < text.length) {
    tokens.push({ kind: "text", text: text.slice(cursor) });
  }

  return tokens;
};

/**
 * Unique cited use case numbers in order of appearance within one text string.
 */
export const citedUseCases = (text: string): number[] => {
  const seen = new Set<number>();
  const result: number[] = [];
  for (const match of text.matchAll(USE_CASE_REF_RE)) {
    const num = Number(match[1]);
    if (!seen.has(num)) {
      seen.add(num);
      result.push(num);
    }
  }
  return result;
};

/**
 * Resolve a use case page href through the element reference registry so
 * `WikiLinkHoverProvider` matches the link and renders its hover preview.
 */
export const useCaseHrefOf = (
  references: ElementReferenceRegistry,
  projectSlug: string,
  number: number,
): string => {
  const kind = references.kinds().find((it) => it.kind === "usecase");
  if (kind) {
    return kind.href(projectSlug, { number, title: "" });
  }
  return `/${projectSlug}/requirements/use-cases/${number}`;
};

export interface ScenarioRefsContextValue {
  projectId: number;
  projectSlug: string;
  isOpen: (slotKey: string, depth: number) => boolean;
  toggle: (slotKey: string, depth: number) => void;
}

// Context exemption: scenario expansion state is scoped to a single
// `UseCaseScenario` subtree (not app-wide), so each mounted scenario card
// tracks its own Open all / Close all default and per-chip overrides.
export const ScenarioRefsContext =
  createContext<ScenarioRefsContextValue | null>(null);

export const useScenarioRefs = (): ScenarioRefsContextValue | null =>
  useContext(ScenarioRefsContext);
