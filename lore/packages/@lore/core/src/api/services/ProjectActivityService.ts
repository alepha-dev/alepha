import { $inject } from "alepha";
import { type AuditEntity, AuditService } from "alepha/api/audits";
import type { UserAccountToken } from "alepha/security";

// The helper the UI labels a user with, so an actor reads identically in an
// activity feed and on the quest page. Precedent for reaching across:
// `FolioAttachmentService` imports `folioAssetPath` from the same tree. Pure
// function, no imports of its own.
import { displayName } from "../../schemas/displayName.ts";
import type { Project } from "../entities/projects.ts";
import { CapabilityRegistry } from "../schemas/CapabilityRegistry.ts";
import { LoreActivityPermissions } from "../security/LoreActivityPermissions.ts";
import { BotSignatures } from "./BotSignatures.ts";
import { ProjectMembershipService } from "./ProjectMembershipService.ts";
import { ProjectReaderPermissions } from "./ProjectReaderPermissions.ts";
import { ProjectSecurityService } from "./ProjectSecurityService.ts";

/**
 * Project activity feed and filter reads (#E230, #Q5468).
 *
 * Shared by `ProjectController` and `ActivityFeedMetric` so the dashboard tile
 * reads the exact same capability-narrowed, permission-filtered audit feed
 * without injecting the controller.
 */
export class ProjectActivityService {
  /**
   * The audit `type` the Activity feed asks for when every kind the caller
   * wanted belongs to a capability that is off.
   *
   * A value nothing declares, so it matches nothing. Needed because
   * `AuditService.find` drops blank entries from its comma-separated list,
   * which would turn "show me nothing" into "show me everything" - the exact
   * inversion a filter must never make.
   */
  protected static readonly NO_ACTIVITY_KIND = "__disabled__";

  protected readonly auditService = $inject(AuditService);
  protected readonly projectSecurity = $inject(ProjectSecurityService);
  protected readonly capabilityRegistry = $inject(CapabilityRegistry);
  protected readonly readers = $inject(ProjectReaderPermissions);
  protected readonly membership = $inject(ProjectMembershipService);
  protected readonly signatures = $inject(BotSignatures);

  /**
   * The Activity table's read, gate already passed: the action on
   * `ProjectController`, and the dashboard's activity tile (#Q2659), which must
   * be narrowed to the enabled capabilities and name actors exactly as the page
   * does.
   */
  public async activityPage(
    projectId: number,
    query: {
      page?: number;
      size?: number;
      sort?: string;
      userId?: string;
      /**
       * One bot, by `BotSignatures.keyOf`.
       */
      delegate?: string;
      /**
       * `false`: only what accounts did themselves, no bot of theirs.
       */
      delegated?: boolean;
      type?: string;
      action?: string;
      resourceType?: string;
      resourceId?: string;
      after?: string;
      createdAt?: string[];
    },
    options: {
      /**
       * Whether rows carry their audit `metadata`. Off unless asked: the
       * metadata of a project-layer event names people (an invitee's
       * address, a rank moved from one member to another), so only a caller
       * holding `member:read` gets it. The description, the kind and the actor's display name are the
       * feed everyone reads.
       */
      metadata?: boolean;
      /**
       * The rank permissions of whoever reads the page (#Q3794): a row is
       * shown only when they hold the permission its kind names in
       * `LoreActivityPermissions`. The route's gate is `project:read`, the
       * floor, so this is what keeps a feedback title or an app name from a
       * rank that does not read them. Required, so a new caller cannot forget
       * it: `ProjectReaderPermissions` gives it.
       */
      reader: readonly string[];
      /**
       * Who reads: a bot's job is linked for one who may open it. Absent, no
       * row links to a job.
       */
      user?: UserAccountToken;
    },
  ) {
    const window = this.activityWindow(query.createdAt);
    const page = await this.auditService.find({
      ...query,
      ...window,
      type: await this.activityTypes(projectId, query.type, options.reader),
      // Both halves, always: every project-layer index leads on the pair,
      // and a `scopeId` alone would fall off them onto a scan.
      scopeType: "project",
      scopeId: String(projectId),
    });

    // One lookup for the whole page, and only when something needs a name.
    const actorIds = new Set(
      page.content.map((row) => row.userId).filter(Boolean),
    );
    const stored = page.content.map((row) =>
      BotSignatures.ofKey(row.delegate, row.metadata?.jobId),
    );
    const [people, botOf] = await Promise.all([
      actorIds.size ? this.membership.membersOf(projectId) : [],
      this.signatures.resolve(projectId, options.user, stored),
    ]);

    return {
      ...page,
      content: page.content.map((row, index) => ({
        id: row.id,
        createdAt: row.createdAt,
        type: row.type,
        action: row.action,
        userId: row.userId,
        delegate: row.delegate,
        resourceType: row.resourceType,
        resourceId: row.resourceId,
        description: row.description,
        metadata: options.metadata ? this.shownMetadata(row) : undefined,
        // A coalesced burst and its span (#1872). Defaulted rather than
        // passed through, because rows written before the column existed
        // read as null and every consumer would need the same guard.
        eventCount: row.eventCount ?? 1,
        updatedAt: row.updatedAt,
        // Absent with no user (the system acted) and for an account the
        // project can no longer name: the page words each (#Q3828), and a
        // raw id was what a deleted account printed before.
        actor: (() => {
          const person = row.userId
            ? people.find((it) => it.id === row.userId)
            : undefined;
          return person ? displayName(person, row.userId) : undefined;
        })(),
        bot: botOf(stored[index]),
      })),
    };
  }

  /**
   * A row's metadata without the job of the bot that signed it (#E251): the
   * job is answered as `bot.jobId`, and only to a reader who may open it.
   */
  protected shownMetadata(row: AuditEntity): AuditEntity["metadata"] {
    if (!row.delegate || !row.metadata) return row.metadata;
    const { jobId: _signed, ...shown } = row.metadata;
    return Object.keys(shown).length > 0 ? shown : undefined;
  }

  /**
   * The activity filter dropdown options available to the reader on this
   * project.
   */
  public async activityFilters(
    projectId: number,
    user: UserAccountToken,
    project: Project,
  ) {
    const enabled = await this.projectSecurity.capabilitiesOf(projectId);
    const reader = await this.readers.ofOne(user, project);
    // The same predicates the rows are narrowed with in
    // `enabledActivityKinds`, options and the reader's rank included, so
    // the dropdown never offers a kind the table hides.
    const pairs = this.auditService
      .getDistinctActions({ scope: "project" })
      .filter(
        (pair) =>
          this.capabilityRegistry.isActivityKindEnabled(pair.type, enabled) &&
          LoreActivityPermissions.reads(reader, pair.type),
      );
    return {
      types: [...new Set(pairs.map((pair) => pair.type))].sort(),
      actions: [...new Set(pairs.map((pair) => pair.action))].sort(),
      pairs: pairs.map((pair) => ({ type: pair.type, action: pair.action })),
      bots: await this.signatures.botsOf(projectId),
    };
  }

  /**
   * A range of calendar days as the instant window `AuditService.find` takes.
   *
   * ⚠️ **Resolved in UTC, on purpose.** A reader filtering "8 Sep" arguably
   * means their local 8 Sep, but the server is not told their offset, and UTC
   * is what makes a shared link select the same rows for everyone. Recorded
   * as a choice rather than left to happen by accident; a per-request
   * timezone is a later addition, not a bug against this.
   *
   * The end is inclusive to the last millisecond of the day, which is what
   * makes a one-day range select that day rather than nothing.
   */
  protected activityWindow(range?: string[]): { from?: string; to?: string } {
    // `z.dateRange()` guarantees exactly two ends by the time a request
    // reaches a handler, but its INFERRED type is `string[]` - `.length(2)` is
    // a runtime check and TypeScript cannot read it. The guard is for the
    // compiler and for any caller reaching this outside a validated request.
    if (!range || range.length !== 2) return {};
    const [start, end] = range;
    return {
      from: `${start}T00:00:00.000Z`,
      to: `${end}T23:59:59.999Z`,
    };
  }

  /**
   * The audit `type` filter the Activity feed reads with.
   *
   * ⚠️ **The feed is Core; what it SHOWS is not.** A project that turns Work
   * off keeps every quest it had, and every audit row about them - disabling
   * hides and never deletes. So the rows of a capability that is off are
   * filtered out here rather than purged, and come back untouched when the
   * switch does.
   *
   * Returns `undefined` when nothing is disabled, which is the common case
   * and leaves the query exactly as it was: an unfiltered index seek, no
   * `type IN (…)` at all. `AuditService.find` takes a comma-separated list,
   * so the narrowed form is still one statement.
   *
   * The caller's own `type` wins where it is narrower, and is intersected
   * rather than replaced: a member asking for `quest` on a project without
   * Work gets nothing, which is the true answer, not every other kind.
   */
  protected async activityTypes(
    projectId: number,
    asked: string | undefined,
    reader: readonly string[],
  ): Promise<string | undefined> {
    const declared = [
      ...new Set(
        this.auditService
          .getDistinctActions({ scope: "project" })
          .map((pair) => pair.type),
      ),
    ];
    // Narrowed twice: to the capabilities that are on, then to the kinds the
    // reader's rank reads (#Q3794). An owner holds every kind, so their
    // query stays the unfiltered index seek.
    const allowed = (
      await this.enabledActivityKinds(projectId, declared)
    ).filter((type) => LoreActivityPermissions.reads(reader, type));

    const wanted = asked
      ?.split(",")
      .map((value) => value.trim())
      .filter(Boolean);

    if (!wanted?.length) {
      if (allowed.length === declared.length) return undefined;
      // Nothing left to show: an empty string reads as "no filter"
      // downstream, so name a type nothing ever writes.
      return allowed.length
        ? allowed.join(",")
        : ProjectActivityService.NO_ACTIVITY_KIND;
    }

    const kept = wanted.filter((type) => allowed.includes(type));
    // Every kind the caller asked for belongs to a capability that is off.
    // An empty string reads as "no filter" downstream - `AuditService` drops
    // blank entries - and would widen the answer to everything, so name a
    // type nothing ever writes.
    return kept.length
      ? kept.join(",")
      : ProjectActivityService.NO_ACTIVITY_KIND;
  }

  /**
   * Which of `declared` this project's capabilities, and their options, allow.
   *
   * Core kinds are owned by nobody and always pass, which today is `member`
   * and `project` - a project with no capabilities at all still has members
   * and still gets renamed. A kind whose surface hangs off an option (Epic,
   * Release) also needs that option on: see
   * `CapabilityRegistry.isActivityKindEnabled`, which the filter dropdown
   * reads too.
   */
  protected async enabledActivityKinds(
    projectId: number,
    declared: string[],
  ): Promise<string[]> {
    const enabled = await this.projectSecurity.capabilitiesOf(projectId);
    return declared.filter((type) =>
      this.capabilityRegistry.isActivityKindEnabled(type, enabled),
    );
  }
}
