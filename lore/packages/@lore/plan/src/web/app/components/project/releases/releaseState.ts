import type { BadgeTone } from "@alepha/ui";
import type { LucideIcon } from "lucide-react";
import { CircleCheck, CircleDashed, CircleDotDashed } from "lucide-react";

import type { ReleaseResource } from "../../../../../api/schemas/releaseResourceSchema.ts";

/**
 * A release has THREE states: a draft (#Q6382), planned for later and holding
 * only drafts; open, being filled; released, its counts frozen. There is no
 * "active" state because nothing pauses.
 *
 * It is derived from two timestamps, `releasedAt` and `draftAt`, and is
 * deliberately not a `status` column the way an epic has one. Deriving it is
 * what keeps the two from disagreeing: the timestamps are what the server
 * writes and what every server-side guard reads, so a stored duplicate could
 * only ever drift from them.
 *
 * ⚠️ **The DEFAULT release is not a value here.** `releases.defaultSince`
 * says which open release finished work lands in when nobody filed it
 * anywhere; a default release is still `open`, and it is rendered as a second,
 * orthogonal chip beside the state chip. Folding it into this union would make
 * the state filter on `ProjectReleases` lie: filtering "open" would hide the
 * default release, which is open.
 */
export type ReleaseState = "draft" | "open" | "released";

export const releaseState = (release: ReleaseResource): ReleaseState =>
  release.releasedAt ? "released" : release.draftAt ? "draft" : "open";

export type ReleaseStateLabelKey =
  | "release.group.draft"
  | "release.group.open"
  | "release.group.released";

export const STATE_LABEL_KEYS: Record<ReleaseState, ReleaseStateLabelKey> = {
  draft: "release.group.draft",
  open: "release.group.open",
  released: "release.group.released",
};

/**
 * The same semantic scale the epic statuses use (`epicStatus.ts`), at the
 * same points of the lifecycle: in flight is `warning`, finished is
 * `success`. A release and the epics inside it therefore read as the same
 * colour when they are at the same stage.
 *
 * A draft is `neutral`, like a draft epic. There is no `info`: an epic is
 * ready before it starts, a release opens and is being filled at once.
 */
export const STATE_TONE: Record<ReleaseState, BadgeTone> = {
  draft: "neutral",
  open: "warning",
  released: "success",
};

/**
 * One glyph per state, so the chip survives monochrome and anyone who does
 * not separate amber from emerald. All are the same circles the epic chips
 * use, at the three points a release can be at.
 */
export const STATE_ICONS: Record<ReleaseState, LucideIcon> = {
  draft: CircleDashed,
  open: CircleDotDashed,
  released: CircleCheck,
};
