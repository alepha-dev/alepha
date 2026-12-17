import type { I18nProvider } from "alepha/react/i18n";
import {
  Archive,
  CircleCheck,
  CircleDot,
  ClipboardCheck,
  type LucideIcon,
  MessageCircleQuestion,
  NotebookPen,
  Play,
} from "lucide-react";

import { compareReleaseTags } from "../../../../../api/releaseOrder.ts";
import type { EpicResource } from "../../../../../api/schemas/epicResourceSchema.ts";
import type { ReleaseResource } from "../../../../../api/schemas/releaseResourceSchema.ts";
import { STATUS_ORDER } from "./epicStatus.ts";

/**
 * The release an epic ships in, or `undefined` when it has none.
 */
export const releaseOf = (
  epic: EpicResource,
  releases?: ReleaseResource[],
): ReleaseResource | undefined => {
  if (!epic.releaseId) return undefined;
  return releases?.find((release) => release.id === epic.releaseId);
};

/**
 * Client-side sort over the full epic list. Supports the six sortable
 * columns; anything else falls back to epic number ascending.
 */
export const sortEpics = (
  items: EpicResource[],
  sort?: string,
  releases?: ReleaseResource[],
): EpicResource[] => {
  const field = sort?.replace(/^-/, "");
  const dir = sort?.startsWith("-") ? -1 : 1;
  const rows = [...items];
  rows.sort((a, b) => {
    if (field === "updatedAt") {
      return (
        (new Date(a.updatedAt).getTime() - new Date(b.updatedAt).getTime()) *
        dir
      );
    }
    if (field === "title") {
      return a.title.localeCompare(b.title) * dir;
    }
    if (field === "status") {
      return (STATUS_ORDER[a.status] - STATUS_ORDER[b.status]) * dir;
    }
    if (field === "releaseId") {
      const relA = releaseOf(a, releases);
      const relB = releaseOf(b, releases);
      if (!relA || !relB) {
        if (!relA && !relB) return a.number - b.number;
        return relA ? -1 : 1;
      }
      return (
        compareReleaseTags(relA.tag, relB.tag) * dir ||
        (relA.number - relB.number) * dir ||
        a.number - b.number
      );
    }
    if (field === "dependsOnNumber") {
      const depA = a.dependsOnNumber;
      const depB = b.dependsOnNumber;
      if (depA === undefined || depB === undefined) {
        if (depA === undefined && depB === undefined) {
          return a.number - b.number;
        }
        return depA !== undefined ? -1 : 1;
      }
      return (depA - depB) * dir || a.number - b.number;
    }
    if (field === "reviewCount") {
      return (
        ((a.reviewCount ?? 0) - (b.reviewCount ?? 0)) * dir ||
        a.number - b.number
      );
    }
    if (field === "number") {
      return (a.number - b.number) * dir;
    }
    return a.number - b.number;
  });
  return rows;
};

/**
 * Whether the server will shelve this epic: any status but `completed` or
 * `shelved`.
 */
export const isShelvable = (epic: Pick<EpicResource, "status">): boolean =>
  epic.status !== "completed" && epic.status !== "shelved";

export type EpicPresetKey =
  | "open"
  | "active"
  | "ready"
  | "drafts"
  | "done"
  | "shelved"
  | "reviews";

export type EpicPresetCounts = Record<EpicPresetKey, number>;

/**
 * The statuses of an epic not yet finished: the Open preset's filter and its
 * count, from one list so the badge matches what the preset lists.
 */
export const EPIC_OPEN_STATUSES: readonly EpicResource["status"][] = [
  "draft",
  "ready",
  "in_progress",
  "landing",
];

/**
 * The presets the epics rail offers, in its order (#Q3780).
 */
export const EPIC_PRESETS: Array<{
  key: EpicPresetKey;
  icon: LucideIcon;
  group: "primary" | "secondary";
  tone?: "danger";
  quiet?: boolean;
  values: {
    status?: EpicResource["status"][];
    reviews?: "open";
  };
}> = [
  {
    key: "open",
    icon: CircleDot,
    group: "primary",
    values: { status: [...EPIC_OPEN_STATUSES] },
  },
  {
    key: "active",
    icon: Play,
    group: "primary",
    values: { status: ["in_progress"] },
  },
  {
    key: "ready",
    icon: ClipboardCheck,
    group: "primary",
    values: { status: ["ready"] },
  },
  {
    key: "drafts",
    icon: NotebookPen,
    group: "primary",
    values: { status: ["draft"] },
  },
  {
    key: "done",
    icon: CircleCheck,
    group: "primary",
    quiet: true,
    values: { status: ["completed"] },
  },
  {
    key: "shelved",
    icon: Archive,
    group: "primary",
    quiet: true,
    values: { status: ["shelved"] },
  },
  {
    key: "reviews",
    icon: MessageCircleQuestion,
    group: "secondary",
    tone: "danger",
    values: { reviews: "open" },
  },
];

/**
 * Each preset's count over the epics the kept filters (release, search) leave.
 */
export const epicPresetCounts = (epics: EpicResource[]): EpicPresetCounts => ({
  open: epics.filter((epic) => EPIC_OPEN_STATUSES.includes(epic.status)).length,
  active: epics.filter((epic) => epic.status === "in_progress").length,
  ready: epics.filter((epic) => epic.status === "ready").length,
  drafts: epics.filter((epic) => epic.status === "draft").length,
  done: epics.filter((epic) => epic.status === "completed").length,
  shelved: epics.filter((epic) => epic.status === "shelved").length,
  reviews: epics.filter((epic) => (epic.openQuestions ?? 0) > 0).length,
});

/**
 * The open review blockers or questions on an epic row's title line.
 */
export const REVIEW_BADGE_CLASS =
  "ml-auto inline-flex shrink-0 items-center gap-1 text-xs max-md:tabular-nums max-md:after:content-[attr(data-count)_/_'']";

/**
 * The badge's sentence, singular for one ("1 review blocker open").
 */
export const reviewBadgeText = (
  tr: I18nProvider["tr"],
  kind: "openBlockers" | "openQuestions",
  count: number,
): string =>
  kind === "openBlockers"
    ? tr(
        count === 1
          ? "epic.list.openBlockers.one"
          : "epic.list.openBlockers.other",
        { args: [String(count)] },
      )
    : tr(
        count === 1
          ? "epic.list.openQuestions.one"
          : "epic.list.openQuestions.other",
        { args: [String(count)] },
      );
