import { isValidElement, type ReactNode } from "react";

import type { ColumnDef } from "./dataTableTypes.ts";

export type MobileColumnEntry<T> = [string, ColumnDef<T>];

export interface MobileColumnBuckets<T> {
  title: MobileColumnEntry<T>[];
  badge: MobileColumnEntry<T>[];
  body: MobileColumnEntry<T>[];
  meta: MobileColumnEntry<T>[];
  detail: MobileColumnEntry<T>[];
}

const BADGE_KEY_RE =
  /^(status|state|type|kind|level|severity|priority|origin|role|roles|release|releaseId|tag|tags|env|environment|mode|channel|enabled|active|visibility|verdict|outcome|result)$/i;

const META_KEY_RE =
  /^(updatedAt|createdAt|timestamp|date|lastSeen|lastSeenAt|finishedAt|startedAt|completedAt|publishedAt|sentAt|deliveredAt|occurredAt|time|when|duration|age)$/i;

/**
 * Buckets a table's visible columns into the semantic slots of a mobile feed
 * item (`title`, `badge`, `body`, `meta`, `detail`).
 *
 * When any column declares an explicit `mobile` role, those declarations are
 * respected directly (with unannotated columns falling into `detail`, and the
 * first non-hidden column promoted to `title` if none was tagged `title`).
 *
 * When no column declares `mobile`, roles are inferred automatically so every
 * existing `DataTable` adapts cleanly without caller changes:
 * - the flexible primary column (`w-full` / `max-w-0`), or else the first
 *   visible column, becomes `title`;
 * - narrow columns placed before the title (typically `status`) and common
 *   categorical columns become `badge`;
 * - common timestamp/duration columns become `meta`;
 * - all other columns become labeled `detail` entries.
 */
export const resolveMobileColumns = <T>(
  columns: Array<MobileColumnEntry<T>>,
): MobileColumnBuckets<T> => {
  const buckets: MobileColumnBuckets<T> = {
    title: [],
    badge: [],
    body: [],
    meta: [],
    detail: [],
  };

  if (columns.length === 0) return buckets;

  const hasExplicit = columns.some(([, def]) => def.mobile !== undefined);

  if (hasExplicit) {
    for (const entry of columns) {
      const role = entry[1].mobile ?? "detail";
      if (role === "hidden") continue;
      buckets[role].push(entry);
    }
    if (buckets.title.length === 0) {
      const fallback = columns.find(([, def]) => def.mobile !== "hidden");
      if (fallback) {
        for (const list of [
          buckets.badge,
          buckets.body,
          buckets.meta,
          buckets.detail,
        ]) {
          const idx = list.indexOf(fallback);
          if (idx >= 0) list.splice(idx, 1);
        }
        buckets.title.push(fallback);
      }
    }
    return buckets;
  }

  // Zero-config heuristic: the flexible column (`w-full` or `max-w-0`) is
  // almost always the row's primary identifier in Alepha tables.
  let titleIndex = columns.findIndex(([, def]) => {
    const cls = def.className ?? "";
    return /\b(w-full|max-w-0)\b/.test(cls);
  });
  if (titleIndex === -1) {
    titleIndex = 0;
  }

  columns.forEach((entry, index) => {
    const [key] = entry;
    if (index === titleIndex) {
      buckets.title.push(entry);
      return;
    }
    if (index < titleIndex || BADGE_KEY_RE.test(key)) {
      buckets.badge.push(entry);
      return;
    }
    if (META_KEY_RE.test(key)) {
      buckets.meta.push(entry);
      return;
    }
    buckets.detail.push(entry);
  });

  return buckets;
};

const isBlankText = (text: string): boolean => {
  const trimmed = text.trim();
  return (
    trimmed === "" || trimmed === "-" || trimmed === "–" || trimmed === "—"
  );
};

/**
 * Whether a rendered cell holds no meaningful value and should be omitted from
 * a mobile item's labeled `detail` grid (empty strings, null/false, bare
 * placeholder dashes like `"-"` / `"–"` / `"—"`, or empty element wrappers).
 */
export const isEmptyCellNode = (node: ReactNode): boolean => {
  if (node === null || node === undefined || typeof node === "boolean") {
    return true;
  }
  if (typeof node === "string") {
    return isBlankText(node);
  }
  if (isValidElement<{ children?: ReactNode }>(node)) {
    const children = node.props?.children;
    if (children === undefined || children === null || children === false) {
      return typeof node.type === "string" && node.type === "span";
    }
    if (typeof children === "string") {
      return isBlankText(children);
    }
  }
  return false;
};
