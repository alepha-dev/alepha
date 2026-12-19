import {
  compareReleaseTags,
  parseReleaseTag,
} from "../../../../../api/releaseOrder.ts";
import type { ReleaseResource } from "../../../../../api/schemas/releaseResourceSchema.ts";

/**
 * Picks the latest published (released) version label for a project from
 * `currentReleasesAtom` (#Q5709).
 *
 * - Ignores unreleased rows (`!releasedAt`).
 * - When any published release has a version-shaped tag (`parseReleaseTag`),
 *   the highest version wins (`compareReleaseTags`, matching `releaseBumps`'s
 *   `suggestedReleaseTag` anchor rule), breaking ties by most recent
 *   `releasedAt`, then highest `number`.
 * - When only non-version-shaped tags have shipped, falls back to the most
 *   recent `releasedAt`, then highest `number`.
 * - Returns `release.tag ?? release.title`, or `undefined` when no release has
 *   been published yet.
 */
export const latestReleasedVersion = (
  releases: readonly ReleaseResource[] | undefined,
): string | undefined => {
  const published = (releases ?? []).filter((release) =>
    Boolean(release.releasedAt),
  );
  if (published.length === 0) return undefined;

  const versioned = published.filter(
    (release) =>
      Boolean(release.tag) && parseReleaseTag(release.tag!) !== undefined,
  );
  if (versioned.length > 0) {
    const best = versioned.reduce((winner, candidate) => {
      const tagOrder = compareReleaseTags(candidate.tag, winner.tag);
      if (tagOrder !== 0) return tagOrder > 0 ? candidate : winner;
      const timeOrder = (candidate.releasedAt ?? "").localeCompare(
        winner.releasedAt ?? "",
      );
      if (timeOrder !== 0) return timeOrder > 0 ? candidate : winner;
      return candidate.number > winner.number ? candidate : winner;
    });
    return best.tag ?? best.title;
  }

  const best = published.reduce((winner, candidate) => {
    const timeOrder = (candidate.releasedAt ?? "").localeCompare(
      winner.releasedAt ?? "",
    );
    if (timeOrder !== 0) return timeOrder > 0 ? candidate : winner;
    return candidate.number > winner.number ? candidate : winner;
  });
  return best.tag ?? best.title;
};
