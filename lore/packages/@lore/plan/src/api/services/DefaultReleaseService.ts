import { $repository, sql } from "alepha/orm";

import { type Release, releases } from "../entities/releases.ts";
import { compareReleaseTags, parseReleaseTag } from "../releaseOrder.ts";

/**
 * The project's DEFAULT release: where a completed quest that names no
 * release, and inherits none from its epic, lands.
 *
 * ## What it is, and what it is not
 *
 * A quality-of-life fallback, not a lifecycle stage. N releases stay open, a
 * hotfix is still a release created beside the one it patches, and
 * `ReleaseController`'s deliberate absence of a one-open-at-a-time guard is
 * untouched. A default release is always `open`, never a draft: a draft that
 * becomes the default opens in the same statement (#Q6382), its quests and
 * epics staying drafts.
 *
 * Zero defaults is a normal, supported state. Creating the first release of a
 * project does NOT make it the default: pointing intake somewhere is an
 * explicit act, and nothing ever picks a default for a project that has none.
 *
 * ## Publishing hands it on
 *
 * The one move nobody asks for is {@link DefaultReleaseService.successor}:
 * when the default ships, intake moves to the release next in line. That is
 * not a guess on a project's behalf. It only carries on a choice the owner
 * already made, that this project has a default at all, and it follows a rule
 * a reader can check: the lowest open release above the one that shipped
 * whose patch is zero.
 *
 * ## Why the swap is one statement
 *
 * A clear-then-set pair outside a transaction can leave a project with two
 * defaults or with none; one statement is atomic for every caller, in a
 * transaction or not. `ProjectController.transferOwnership` solved this exact shape for
 * the one-owner rule; {@link DefaultReleaseService.set} copies it, and the
 * write path being single is the invariant.
 *
 * ⚠️ **There is deliberately no partial unique index behind it.** A
 * `UNIQUE (projectId) WHERE default_since IS NOT NULL` looks like the obvious
 * belt and is a bug: SQLite checks uniqueness per row as the `UPDATE` walks
 * the table, so a statement that sets one row and clears another transiently
 * holds two and throws depending on row order, with no deferred constraint to
 * fall back on. The index on the entity is non-unique, for lookup only.
 *
 * ## Why the readers are separate from the writer
 *
 * {@link DefaultReleaseService.openDefault} is what `QuestController`'s
 * completion path and `EpicWorkflowService.startIfReady` ask, and it is
 * **best effort by construction**: it answers `undefined` for a project with
 * no default, for a default that has since been published, and for a read
 * that failed. A quest that will not close, or an epic that will not start,
 * because of a planning convenience is a worse bug than a missed attachment,
 * which is why neither of those paths goes through
 * `ReleaseAttachmentService.resolve` - that method throws, by design.
 */
export class DefaultReleaseService {
  releases = $repository(releases);

  /**
   * The row that carries `defaultSince`, whatever state it is in.
   *
   * Used by the write path, which has to name the release intake was taken
   * away from, and by the audit row. Readers deciding where to put work want
   * {@link DefaultReleaseService.openDefault} instead.
   */
  async current(projectId: number): Promise<Release | undefined> {
    return await this.releases.findOne({
      where: {
        projectId: { eq: projectId },
        defaultSince: { isNotNull: true },
      },
    });
  }

  /**
   * The project's default release, only if it is still open.
   *
   * Never throws: every caller is on a path that must complete whether or not
   * a release is waiting for its output.
   *
   * ⚠️ The published check is re-read here rather than assumed. The window is
   * small and real: a concurrent `publishRelease` can land after the caller
   * read the release, which no transaction of the caller's prevents, and
   * would otherwise leave the frozen counts disagreeing with the contents by
   * one.
   */
  async openDefault(projectId: number): Promise<Release | undefined> {
    const release = await this.current(projectId).catch(() => undefined);
    return release && !release.releasedAt ? release : undefined;
  }

  /**
   * The release intake moves to when `published`, the default, ships, or
   * `undefined` when nothing is next in line.
   *
   * Next in line is the LOWEST open release above `published` whose patch is
   * zero. "The next minor, else the next major" needs no second rule: every
   * minor of a major sorts below the next major, so `0.30.0` is picked over
   * `1.0.0` for free, and `1.0.0` only once no `0.x.0` is left above.
   *
   * What it never picks, each for a reason:
   *
   * - **A patch** (`0.29.1`). A hotfix is filed by hand, beside the release it
   *   patches, and intake catching loose work into it would put unrelated
   *   quests in a hotfix's changelog.
   * - **A prerelease** (`1.0.0-rc.1`), for the same reason as a patch: it is a
   *   side step on the way to its release, not the next line of work.
   * - **Anything at or below `published`.** An older release somebody left
   *   open is not "next", and moving intake backwards would be a surprise.
   * - **A tag that is not a version** (`demo-2`). It has no place in the
   *   sequence, and a named `published` (`demo-1`) has no "next" at all.
   *
   * A draft release is picked like any other, and opens as it takes intake.
   *
   * Ordered by the parsed tag, never by `number`: a release's `number` is
   * creation order, and planning `1.0.0` before `0.30.0` is ordinary.
   */
  async successor(published: Release): Promise<Release | undefined> {
    if (!published.tag || !parseReleaseTag(published.tag)) return undefined;

    const open = await this.releases.findMany({
      where: {
        projectId: { eq: published.projectId },
        releasedAt: { isNull: true },
      },
    });

    return open
      .filter(
        (release) =>
          release.id !== published.id &&
          this.isMainLine(release.tag) &&
          compareReleaseTags(release.tag, published.tag) > 0,
      )
      .sort((a, b) => compareReleaseTags(a.tag, b.tag) || a.number - b.number)
      .at(0);
  }

  /**
   * Whether a tag names a release on the main line: a version whose patch,
   * and every segment after it, is zero, with no prerelease suffix. `0.30`
   * counts, and reads as `0.30.0` the way the Releases table sorts it.
   */
  protected isMainLine(tag: string | undefined): boolean {
    const parts = tag ? parseReleaseTag(tag) : undefined;
    if (!parts || parts.pre) return false;
    return parts.core.slice(2).every((segment) => segment === 0);
  }

  /**
   * Point the project's intake at one release, or at nothing.
   *
   * ⚠️ **One statement per direction, and that is the whole design.** See the
   * class doc: a clear-then-set pair is atomic only inside a transaction, one
   * statement always. The swap is one `updateMany` whose `SET` is a `CASE` on
   * the row id.
   *
   * `touch: false` because moving intake is bookkeeping, not an edit of either
   * release: the activity feed reads `updatedAt` (`releaseEvents`), and must
   * not report both rows as changed.
   *
   * ⚠️ **The target must still be unpublished, and the statement says so**
   * (#Q2550). The caller read it unpublished, but a publish landing in
   * between (which clears `defaultSince` on that row) would otherwise be
   * overwritten with a default on a published release. The `exists` skips
   * the whole swap instead, and the answer says whether the target is now
   * the default.
   *
   * @param releaseId the release to point at, or `null` to point at nothing
   * @returns whether the swap happened: always `true` for a clear, `false`
   * when the target was no longer an open release of this project
   */
  async set(
    projectId: number,
    releaseId: number | null,
    now: string,
  ): Promise<boolean> {
    if (releaseId == null) {
      await this.releases.updateMany(
        { projectId: { eq: projectId }, defaultSince: { isNotNull: true } },
        { defaultSince: null },
        { touch: false },
      );
      return true;
    }

    const t = this.releases.table;
    // `now` is encoded the way the column stores it, since the CASE is
    // outside the ORM's encoding: SQLite's datetime column is INTEGER epoch
    // milliseconds, and a raw ISO string bound there is stored as TEXT.
    // Postgres resolves an untyped CASE branch to text, which a timestamptz
    // column refuses, so it gets an explicit cast there.
    const since =
      this.releases.provider.dialect === "sqlite"
        ? new Date(now).getTime()
        : sql`CAST(${now} AS timestamptz)`;
    const ids = await this.releases.updateMany(
      {
        projectId: { eq: projectId },
        or: [{ id: { eq: releaseId } }, { defaultSince: { isNotNull: true } }],
        exists: this.releases.subquery({
          id: { eq: releaseId },
          projectId: { eq: projectId },
          releasedAt: { isNull: true },
        }),
      },
      {
        defaultSince: sql`CASE WHEN ${t.id} = ${releaseId} THEN ${since} ELSE NULL END`,
        // A draft opens as it becomes the default (#Q6382). On both rows,
        // since the one intake leaves is never a draft.
        draftAt: null,
      },
      { touch: false },
    );
    return ids.includes(releaseId);
  }
}
