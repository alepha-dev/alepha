import {
  $ownsProject,
  ProjectLimits,
  auditActor,
  auditScope,
} from "@lore/core/api";
import {
  RELEASE_TAG_PATTERN,
  formatReference,
  releaseTagSchema,
} from "@lore/core/schemas";
import { $inject, type Infer, z } from "alepha";
import { DateTimeProvider } from "alepha/datetime";
import { $logger } from "alepha/logger";
import { $repository, $sequence } from "alepha/orm";
import { OwnedResourceProvider, type UserAccountToken } from "alepha/security";
import {
  $action,
  BadRequestError,
  ConflictError,
  ForbiddenError,
  NotFoundError,
  okSchema,
} from "alepha/server";
import { $etag } from "alepha/server/etag";

import { epics } from "../entities/epics.ts";
import { quests } from "../entities/quests.ts";
import { type Release, releases } from "../entities/releases.ts";
import { compareReleaseTags } from "../releaseOrder.ts";
import {
  type ReleaseChangelogGroup,
  releaseChangelogGroupSchema,
} from "../schemas/releaseChangelogGroupSchema.ts";
import { releaseContentQuestSchema } from "../schemas/releaseContentQuestSchema.ts";
import { releaseOutlineSchema } from "../schemas/releaseOutlineSchema.ts";
import { releaseResourceSchema } from "../schemas/releaseResourceSchema.ts";
import { releaseTagRefSchema } from "../schemas/releaseTagRefSchema.ts";
import { DefaultReleaseService } from "../services/DefaultReleaseService.ts";
import { PlanAudits } from "../services/PlanAudits.ts";
import {
  type ReleaseContents,
  ReleaseContentService,
  type ReleaseQuestRow,
} from "../services/ReleaseContentService.ts";
import { ReleaseDependencyService } from "../services/ReleaseDependencyService.ts";
import {
  ReleaseDraftService,
  type ReleaseEdits,
} from "../services/ReleaseDraftService.ts";
import { ReleasePublishGuards } from "../services/ReleasePublishGuards.ts";
import { WorkEventSources } from "../services/WorkEventSources.ts";

export class ReleaseController {
  protected readonly eventSources = $inject(WorkEventSources);
  protected readonly publishGuards = $inject(ReleasePublishGuards);
  protected readonly releases = $repository(releases);
  protected readonly quests = $repository(quests);
  protected readonly dt = $inject(DateTimeProvider);
  protected readonly audits = $inject(PlanAudits);

  protected readonly limits = $inject(ProjectLimits);
  protected readonly contents = $inject(ReleaseContentService);
  protected readonly defaults = $inject(DefaultReleaseService);
  protected readonly dependencies = $inject(ReleaseDependencyService);
  protected readonly drafts = $inject(ReleaseDraftService);

  /**
   * One project-layer audit row for something that happened to a release.
   *
   * `resourceId` is the **tag**: a release is addressed by its tag
   * (`/:projectSlug/releases/0.28.0`), which is what makes this row a link.
   * `tag` is nullable at the column even though the create schema requires
   * it, so the number stands in rather than writing a row that resolves to
   * nothing.
   */
  protected async logRelease(
    action: string,
    release: {
      id: number;
      number: number;
      tag?: string;
      title: string;
      projectId: number;
    },
    user: UserAccountToken | undefined,
    metadata?: Record<string, unknown>,
  ): Promise<void> {
    await this.audits.release.logSuccess(action, {
      ...auditActor(user),
      ...auditScope(release.projectId),
      resourceType: "release",
      resourceId: release.tag ?? String(release.number),
      description: release.title,
      ...(metadata ? { metadata } : {}),
    });
  }
  protected readonly owned = $inject(OwnedResourceProvider);
  protected readonly log = $logger();

  /**
   * Hand the project's intake on from a default that has just been published
   * to the release next in line (`DefaultReleaseService.successor`), and say
   * so in the successor's activity.
   *
   * ⚠️ **Best effort, and that is the design.** This runs as a second write
   * after the publish patch rather than inside its transaction. The
   * publish patch has already cleared `defaultSince`, so a failure here leaves
   * the project with no default, which is exactly what publishing did before
   * this existed, and never a publish that reports failure after it happened.
   *
   * The audit row carries `reason: "publish"` beside `from`, which is what
   * tells this move apart from somebody pointing intake by hand.
   */
  protected async handDefaultOn(
    published: Release,
    user: UserAccountToken,
  ): Promise<void> {
    try {
      const next = await this.defaults.successor(published);
      if (!next) return;

      const swapped = await this.defaults.set(
        published.projectId,
        next.id,
        this.dt.nowISOString(),
      );
      if (!swapped) return;
      await this.logRelease("default", next, user, {
        from: published.tag ?? published.number,
        reason: "publish",
      });
      await this.logOpenedByDefault(next, user);
    } catch (error) {
      this.log.warn("Could not hand the default release on after a publish", {
        projectId: published.projectId,
        releaseId: published.id,
        error,
      });
    }
  }

  /**
   * A draft release that just became the default opened with it (#Q6382):
   * its activity says so, and why.
   */
  protected async logOpenedByDefault(
    release: Release,
    user: UserAccountToken,
  ): Promise<void> {
    if (!release.draftAt) return;
    await this.logRelease("open", release, user, { reason: "default" });
  }

  /**
   * The gates this controller needs: the param names the project, or it names
   * a release that belongs to one.
   *
   * ⚠️ There used to be four, because each shape had an `owner: true` twin:
   * reading a release was member-gated and creating, closing, editing or
   * deleting one was the owner's, since a release is part of a project's
   * configuration rather than of the work. That distinction is a PERMISSION
   * now - `release:read` against `release:manage` - so a rank can carry it and
   * the twins collapse.
   *
   * Declared above the actions: `use: [this.ownsRelease(...)]` is a field
   * initializer reading another field.
   */
  protected ownsProject = (requires: string | string[]) =>
    $ownsProject({ requires, param: "projectId" });

  protected ownsRelease = (requires: string | string[]) =>
    $ownsProject({ requires, repository: () => this.releases, param: "id" });

  /**
   * The same two plus the Plan capability, for the writes.
   *
   * A release holds the epics and quests due to ship in it, so it belongs to
   * Work. Reads stay open: turning Work off hides releases and deletes none
   * of them.
   */
  protected ownsProjectForWork = (requires: string | string[]) =>
    $ownsProject({
      requires,
      param: "projectId",
      capability: "plan",
    });

  protected ownsReleaseForWork = (requires: string | string[]) =>
    $ownsProject({
      requires,
      repository: () => this.releases,
      param: "id",
      capability: "plan",
    });

  /**
   * Per-project sequence for `releases.number`. Replaces the old MAX+1
   * lookup with an atomic counter — race-safe even under concurrent creates.
   *
   * `$sequence` keys its counter on the property name, not the table, so a
   * rename orphans the old counter row and restarts at 1. `chapterNumber`
   * became `milestoneNumber` in the 2026-08 great rename and needed an
   * `UPDATE alepha_sequences` to carry the history across.
   *
   * This rename needed no such UPDATE: the Lore Release migration deletes
   * every milestone row, so there is no history to collide with and
   * `releaseNumber` starting at 1 is the correct answer. The migration
   * `DELETE`s the orphan `milestoneNumber` row rather than repointing it.
   * A future rename of this property is back under the old rule.
   */
  protected releaseNumber = $sequence();

  getReleases = $action({
    path: "/getReleases/:projectId",
    method: "GET",
    use: [
      this.ownsProject("release:read"),
      // `noCache` rather than a `maxAge` window: this list changes the
      // instant someone creates, closes or deletes a release, and a
      // freshness window made those mutations invisible to the browser for
      // its whole duration. `no-cache` still lets the ETag answer 304, so
      // revalidation stays cheap; it only forbids serving the body without
      // asking.
      $etag({ control: { private: true, noCache: true } }),
    ],
    schema: {
      params: z.object({
        projectId: z.integer(),
      }),
      response: z.array(releaseResourceSchema),
    },
    handler: async ({ params }) => this.listReleases(params.projectId),
  });

  /**
   * {@link getReleases} without the frozen changelog: what a project reads
   * when it opens (`WorkProjectLoader`, #Q5152), for its pickers, the quests
   * table's Release column and the badges. None of them shows a changelog,
   * and on a project with twenty published releases `changelog` and
   * `changelogGroups` were 780 KB of a 790 KB answer, paid on every project
   * navigation. The changelog tab reads its own.
   *
   * Same rows, same order, same progress rollup: only the two columns are
   * left out of the select, so the list stays a `releaseResourceSchema`
   * array, whose changelog fields are optional.
   */
  getReleaseRefs = $action({
    path: "/getReleaseRefs/:projectId",
    method: "GET",
    use: [
      this.ownsProject("release:read"),
      $etag({ control: { private: true, noCache: true } }),
    ],
    schema: {
      params: z.object({
        projectId: z.integer(),
      }),
      response: z.array(releaseResourceSchema),
    },
    handler: async ({ params }) =>
      this.listReleases(params.projectId, { refs: true }),
  });

  /**
   * One release by its tag, without its progress or its changelog: what an
   * MCP tool turns a `release_tag` into an id with (#Q6386). The tag is
   * matched with its case, as everywhere.
   */
  getReleaseByTag = $action({
    path: "/projects/:projectId/releases/:tag",
    method: "GET",
    use: [this.ownsProject("release:read")],
    schema: {
      params: z.object({
        projectId: z.integer(),
        tag: z.string(),
      }),
      response: releaseTagRefSchema,
    },
    handler: async ({ params }) => {
      const [release] = await this.releases.findMany({
        where: {
          projectId: { eq: params.projectId },
          tag: { eq: params.tag },
        },
        columns: ["id", "number", "tag", "draftAt"],
        limit: 1,
      });
      if (!release) {
        throw new NotFoundError(
          `Release '${params.tag}' not found in this project`,
        );
      }
      return release;
    },
  });

  /**
   * The project's OPEN releases with `completed` / `total`, in creation
   * order: the planning index `project_context` shows. Gated like
   * {@link getReleases}, and answered by
   * `ReleaseContentService.openProgressOf` in one parallel step instead of
   * the list's three sequential ones (#Q2636).
   */
  getOpenReleaseProgress = $action({
    path: "/getOpenReleaseProgress/:projectId",
    method: "GET",
    use: [this.ownsProject("release:read")],
    schema: {
      params: z.object({
        projectId: z.integer(),
      }),
      response: z.array(
        releaseResourceSchema
          .pick({
            id: true,
            number: true,
            tag: true,
            title: true,
            targetDate: true,
            defaultSince: true,
            draftAt: true,
          })
          .extend({ completed: z.integer(), total: z.integer() }),
      ),
    },
    handler: async ({ params }) =>
      (await this.contents.openProgressOf(params.projectId))
        .map(({ release, completed, total }) => ({
          id: release.id,
          number: release.number,
          tag: release.tag,
          title: release.title,
          targetDate: release.targetDate,
          defaultSince: release.defaultSince,
          draftAt: release.draftAt,
          completed,
          total,
        }))
        .sort((a, b) => a.number - b.number),
  });

  /**
   * The project's releases with their progress, in version order.
   *
   * A method rather than one action's handler body, because two actions
   * answer it: `getReleases`, and `setDefaultRelease`, which returns the
   * repainted list so the default chip moves without a second request.
   */
  /**
   * Every column of a release but its frozen changelog, for
   * {@link getReleaseRefs}. Derived by exclusion, so a column added to
   * `releases` is read by default.
   */
  protected static readonly REF_COLUMNS = (
    Object.keys(releases.schema.shape) as Array<keyof Release>
  ).filter((column) => column !== "changelog" && column !== "changelogGroups");

  protected async listReleases(
    projectId: number,
    options: { refs?: boolean } = {},
  ): Promise<Array<Infer<typeof releaseResourceSchema>>> {
    const rows: Release[] = await this.releases.findMany({
      where: {
        projectId: { eq: projectId },
      },
      columns: options.refs ? ReleaseController.REF_COLUMNS : undefined,
      orderBy: [{ column: "number", direction: "desc" }],
    });

    // Batched: two queries for the whole page rather than two per row.
    // Only OPEN releases are counted at all - a released one renders
    // entirely from its own frozen columns.
    const progress = await this.contents.progressOfMany(projectId, rows);

    return (
      rows
        .map((release) => ({
          ...release,
          progress: progress.get(release.id)!,
        }))
        // Version order, and it is settled HERE rather than at each of the
        // dozen surfaces that render this list (#1745, from feedback
        // #2075: "sort release by name / 0.28 -> 0.29 -> 1.0").
        //
        // The SQL above orders by `number`, which is a `$sequence` and so
        // only tracks version order while releases happen to be created in
        // it. Planning `1.0.0` before `0.29.0` breaks the proxy, and one
        // project had already done exactly that: its pickers read
        // `0.28.0, 1.0.0, 0.29.0`.
        //
        // Ascending, which is what the report asked for and the opposite of
        // the `desc` above: the surfaces that read this list are pickers and
        // filters, where the oldest open release is the one being planned
        // into. The Releases and Epics tables sort themselves and are
        // unaffected.
        //
        // `number` stays as the explicit tiebreak rather than being left to
        // the sort's stability, because the SQL order it would inherit is
        // descending and this ordering is ascending.
        .sort((a, b) => compareReleaseTags(a.tag, b.tag) || a.number - b.number)
    );
  }

  createRelease = $action({
    method: "POST",
    path: "/createRelease/:projectId",
    use: [this.ownsProjectForWork("release:manage")],
    schema: {
      params: z.object({
        projectId: z.integer(),
      }),
      body: z.object({
        /**
         * The release's identity. Required: the fantasy-name generator that
         * used to fill a title in is gone, and a release is called `0.28.0`.
         */
        tag: releaseTagSchema,
        /**
         * Optional, and defaults to the tag server-side. Kept `NOT NULL` on
         * the column: dropping a `NOT NULL` is not something SQLite's
         * `ALTER TABLE` can do, so making it nullable would force a table
         * rebuild. The rendered result is identical.
         */
        title: z.string().min(1).max(100).optional(),
        description: z.string().meta({ size: "rich" }).optional(),
        targetDate: z.datetime().optional(),
        /**
         * The id of the release to publish before a quest of this one can be
         * accepted (#Q6321).
         */
        dependsOn: z.integer().nullable().optional(),
        /**
         * Create it as a draft (#Q6382): it holds only drafts until it is
         * opened, by hand or by becoming the default.
         */
        draft: z.boolean().optional(),
      }),
      response: releases.schema,
    },
    handler: async ({ params, body, user }) => {
      const tag = this.assertTag(body.tag);
      const dependsOn = await this.dependencies.resolve(
        params.projectId,
        undefined,
        body.dependsOn ?? null,
      );

      // There is deliberately no "one open at a time" guard: `0.28.0`,
      // `1.0.0` and `1.1.0` are meant to coexist, and a hotfix is a new
      // release beside the one it patches rather than a state on it.
      //
      // Exactly one of those open releases MAY be the project's default
      // (`defaultSince`, `setDefaultRelease` below), which is where a
      // completed quest lands when nobody said where it should go. That is a
      // fallback and not a plan: a hotfix is still filled by hand, and zero
      // defaults is a normal state.
      //
      // That makes this cap the ONLY thing bounding the table, so it matters
      // more than it did, not less.
      const maxReleasesPerProject = await this.limits.maxReleasesPerProject();
      const releaseCount = await this.releases.count({
        projectId: { eq: params.projectId },
      });
      if (releaseCount >= maxReleasesPerProject) {
        throw new ForbiddenError(
          `This project has reached the maximum number of releases allowed (${maxReleasesPerProject}).`,
        );
      }

      // After the cap, so a refused create does not burn a number.
      const number = await this.releaseNumber.next(String(params.projectId));

      const release = await this.releases.create({
        projectId: params.projectId,
        number,
        tag,
        title: body.title ?? tag,
        description: body.description ?? "",
        ...(body.targetDate ? { targetDate: body.targetDate } : {}),
        ...(dependsOn != null ? { dependsOn } : {}),
        ...(body.draft ? { draftAt: this.dt.nowISOString() } : {}),
      });
      await this.logRelease("create", release, user);

      return release;
    },
  });

  /**
   * Publish a release. A ONE-WAY door.
   *
   * It does not merely stamp `releasedAt`: it freezes the changelog AND the
   * four progress counts onto the row, and `updateRelease` / attach / detach
   * all refuse afterwards. A released release then renders entirely from its
   * own row with no live query at all. Without that, completing a quest a
   * month after `0.28.0` shipped would silently rewrite what `0.28.0`
   * shipped, which is exactly the dishonesty the frozen changelog exists to
   * prevent.
   */
  publishRelease = $action({
    method: "POST",
    path: "/publishRelease/:id",
    use: [this.ownsReleaseForWork("release:manage")],
    schema: {
      params: z.object({
        id: z.integer(),
      }),
      body: z.object({
        title: z.string().min(1).max(100).optional(),
      }),
      response: releases.schema,
    },
    handler: async ({ body, user }) => {
      const release = this.owned.get<Release>();
      this.assertOpen(release);
      if (release.draftAt) {
        throw new BadRequestError(
          `Cannot publish: ${this.drafts.sentence(release)}.`,
        );
      }
      // What a package building on Plan refuses (#E153: a failing Must
      // requirement, when the project turns that on). Before anything is
      // read or frozen; a guard throws to refuse.
      await this.publishGuards.assertCanPublish(release);

      const withTitle = body.title
        ? { ...release, title: body.title }
        : release;
      // ONE read of the contents for both the changelog and the counts, so
      // the frozen record cannot disagree with itself across two queries.
      const contents = await this.contents.contentsOf(release);
      const { markdown, groups } = this.renderChangelog(withTitle, contents);
      const progress = this.contents.progressOf(release, contents);

      const published = await this.eventSources.publish(
        release,
        {
          releasedAt: this.dt.nowISOString(),
          // Publishing is the natural end of being the intake point, and
          // clearing it here is not optional: without it the next quest
          // completion tries to attach to a published release,
          // `ReleaseAttachmentService.assertOpen` refuses, and the quest cannot
          // close. In the patch this action already builds rather than a second
          // write, so `releasedAt` and `defaultSince: null` always land
          // together in one statement. Handing it on to the next release is
          // `handDefaultOn`, below, and is the part allowed to fail.
          defaultSince: null,
          changelog: markdown,
          // Frozen TOGETHER with the markdown. See `releaseChangelogGroupSchema`
          // for the asymmetry this replaces.
          changelogGroups: groups,
          ...progress,
          ...(body.title ? { title: body.title } : {}),
        },
        user.id,
        contents.quests.length,
      );

      // Publishing is one-way and freezes the record, which is exactly what
      // makes it worth a row.
      await this.logRelease("publish", release, user);

      // Only when THIS release was the default: publishing any other release
      // leaves intake where it is, and a project with no default keeps none.
      // After the publish row, so the activity feed reads in the order it
      // happened.
      if (release.defaultSince) {
        await this.handDefaultOn(published, user);
      }

      return published;
    },
  });

  /**
   * Point this project's intake at a release, or at nothing.
   *
   * The release named here is where a completed quest that names no release,
   * and inherits none from its epic, lands (`QuestController.completeQuest`),
   * and what an epic with no release of its own takes when it starts
   * (`EpicWorkflowService.startIfReady`). A quality-of-life fallback, never a
   * plan: everything can still be filed by hand, and a hotfix always is.
   *
   * ## One action, both directions
   *
   * Omit `releaseId`, or send it as `null`, and the project ends up with no
   * default. That is a legitimate state rather than a degenerate one, so it
   * does not deserve a second endpoint - two of them for one column would
   * have to be kept in step for nothing, and MCP's `release_set_default`
   * clears the same way, by omitting the tag.
   *
   * ## The three refusals
   *
   * 1. A **published** release cannot become the default. Otherwise the next
   *    completion tries to attach to it, `ReleaseAttachmentService.assertOpen`
   *    refuses, and the quest cannot close.
   * 2. A release from **another project** is a 404, not a 403: the caller is
   *    not entitled to learn that an id exists somewhere else. The statement's
   *    own `WHERE project_id` would have made it a silent no-op.
   * 3. `publishRelease` clears `defaultSince` on the row it publishes, in the
   *    patch it already builds. Publishing is the natural end of being the
   *    intake point, and skipping it is the same deadlock as refusal 1. It
   *    then hands the default to the release next in line, when there is one
   *    (`handDefaultOn`), which is the only time the default moves without
   *    this action.
   *
   * `deleteRelease` needs nothing: the flag lives on the row that goes.
   *
   * A DRAFT release is not refused: it opens in the same statement (#Q6382),
   * and its quests and epics stay drafts.
   *
   * The response is the project's whole release list, the same payload
   * `getReleases` answers, because the caller's next move is always to
   * repaint it: the chip moves off one row and onto another, and a second
   * request to learn that is a round trip for nothing.
   */
  setDefaultRelease = $action({
    // `release:manage`, because pointing a project's intake somewhere is
    // configuration rather than work. The swap guards its own target (#Q2550).
    use: [this.ownsProjectForWork("release:manage")],
    method: "PUT",
    path: "/projects/:projectId/releases/default",
    schema: {
      params: z.object({
        projectId: z.integer(),
      }),
      body: z.object({
        /**
         * The release to point intake at. Omitted or `null` clears the
         * default, leaving the project with none.
         */
        releaseId: z.integer().nullable().optional(),
      }),
      response: z.array(releaseResourceSchema),
    },
    handler: async ({ params, body, user }) => {
      const next = body.releaseId ?? null;
      // Read before anything moves: clearing has to name the release intake
      // was taken away from, and the audit row is the only place that is
      // recorded.
      const previous = await this.defaults.current(params.projectId);

      if (next != null) {
        const target = await this.releases.findById(next);
        if (!target || target.projectId !== params.projectId) {
          // Same message for missing and for another project's release, for
          // the reason `ReleaseAttachmentService.resolve` gives.
          throw new NotFoundError(`Release ${next} not found in this project.`);
        }
        if (target.releasedAt) {
          throw new BadRequestError(
            `Cannot make ${target.tag ?? formatReference("release", target.number)} the default release: it has been published.`,
          );
        }
        if (previous?.id !== target.id) {
          const swapped = await this.defaults.set(
            params.projectId,
            target.id,
            this.dt.nowISOString(),
          );
          // Published between the read above and the swap: the statement
          // skipped itself, and the project keeps the default it had.
          if (!swapped) {
            throw new ConflictError(
              `Cannot make ${target.tag ?? formatReference("release", target.number)} the default release: it was published meanwhile.`,
            );
          }
          // The release page's activity feed should say who pointed intake
          // where, and it is the only surface that ever will.
          await this.logRelease(
            "default",
            target,
            user,
            previous ? { from: previous.tag ?? previous.number } : {},
          );
          await this.logOpenedByDefault(target, user);
        }
      } else if (previous) {
        await this.defaults.set(params.projectId, null, this.dt.nowISOString());
        await this.logRelease("undefault", previous, user);
      }

      return await this.listReleases(params.projectId);
    },
  });

  updateRelease = $action({
    method: "POST",
    path: "/updateRelease/:id",
    use: [this.ownsReleaseForWork("release:manage")],
    schema: {
      params: z.object({
        id: z.integer(),
      }),
      body: z.object({
        tag: releaseTagSchema.optional(),
        title: z.string().min(1).max(100).optional(),
        description: z.string().meta({ size: "rich" }).optional(),
        targetDate: z.datetime().nullable().optional(),
        /**
         * The release to publish first, or `null` to clear it (#Q6321).
         */
        dependsOn: z.integer().nullable().optional(),
        /**
         * `false` opens a draft release, its quests and epics staying drafts;
         * `true` puts an open one back to draft, refused while it is the
         * default or holds anything but drafts (#Q6382). The state it already
         * has is a no-op.
         */
        draft: z.boolean().optional(),
      }),
      response: releases.schema,
    },
    handler: async ({ params, body, user }) => {
      const release = this.owned.get<Release>();
      this.assertOpen(release);
      const dependsOn =
        body.dependsOn !== undefined
          ? await this.dependencies.resolve(
              release.projectId,
              release.id,
              body.dependsOn,
            )
          : undefined;

      const { draft, ...edited } = body;
      const fields = Object.keys(edited);
      const edits: ReleaseEdits = {
        ...(body.tag !== undefined ? { tag: this.assertTag(body.tag) } : {}),
        ...(body.title !== undefined ? { title: body.title } : {}),
        ...(body.description !== undefined
          ? { description: body.description }
          : {}),
        ...(body.targetDate !== undefined
          ? { targetDate: body.targetDate ?? null }
          : {}),
        ...(dependsOn !== undefined ? { dependsOn } : {}),
      };

      // The state and the edits in one statement: a tag already taken, or
      // work in the way of a draft, leaves nothing written (#Q6382).
      const moved =
        draft === undefined
          ? false
          : draft
            ? await this.drafts.draft(release, edits)
            : await this.drafts.open(release, edits);
      if (!moved && fields.length === 0) {
        return await this.releases.getById(params.id);
      }
      const updated = moved
        ? await this.releases.getById(params.id)
        : await this.releases.updateById(params.id, edits);
      if (moved) {
        await this.logRelease(draft ? "draft" : "open", updated, user);
      }
      if (fields.length > 0) {
        await this.logRelease("update", updated, user, { fields });
      }

      return updated;
    },
  });

  deleteRelease = $action({
    method: "POST",
    path: "/deleteRelease/:id",
    use: [this.ownsReleaseForWork("release:manage")],
    schema: {
      params: z.object({
        id: z.integer(),
      }),
      response: okSchema,
    },
    handler: async ({ params, user }) => {
      // Read before the row goes - a deleted id names nothing.
      const release = this.owned.get<Release>();

      // Deleting is deliberately cheap. The old guard refused whenever the
      // release's time window had caught any completed quest, which meant a
      // mistyped release locked itself the moment anything completed anywhere
      // in the project. Membership is an assignment now and
      // `quests.releaseId` is `ON DELETE SET NULL`, so nothing is lost here
      // but the row itself.
      await this.releases.deleteById(params.id);
      await this.logRelease("delete", release, user);
      return { ok: true };
    },
  });

  /**
   * What is in this release, broken down: the attached epics each with their
   * OWN progress inside this release, and the loose quests beside them.
   *
   * ⚠️ Per-epic progress counts only the epic's quests **that are in this
   * release**, not the epic's whole quest set. An epic can carry a quest that
   * names a different release (`ReleaseContentService` lets an explicit
   * attachment override its epic's), and counting that quest here would make
   * the epic bars add up to more than the release bar above them.
   *
   * Each epic carries the very quest ROWS its `completed` and `total` were
   * counted from. The page used to fetch them separately, one `getQuests`
   * per card, filtered by epic and blind to which release each quest names —
   * so a card could print `4/7` above a list of nine rows, four of which
   * belonged to another release. One endpoint, one membership answer, one
   * set of numbers.
   */
  getReleaseContents = $action({
    path: "/getReleaseContents/:id",
    method: "GET",
    use: [this.ownsRelease("release:read")],
    schema: {
      params: z.object({
        id: z.integer(),
      }),
      response: z.object({
        epics: z.array(
          z.object({
            id: z.integer(),
            number: z.integer(),
            title: z.string(),
            status: z.string(),
            /**
             * The predecessor epic's id, when set. The release Flow draws
             * the edge between two clusters from it; nothing else here
             * reads it. The same field-list rule as the quest row: absent
             * from this schema, the entity's column serializes nothing.
             */
            dependsOn: epics.schema.shape.dependsOn,
            completed: z.integer(),
            total: z.integer(),
            quests: z.array(releaseContentQuestSchema),
          }),
        ),
        looseQuests: z.array(releaseContentQuestSchema),
      }),
    },
    handler: async () => {
      const release = this.owned.get<Release>();
      const { epics, quests, looseQuests, shelvedQuests } =
        await this.contents.contentsOf(release);

      // `contentsOf` hands back the shelved quests separately, because they
      // are outside every denominator (see `progressOf`). They are still
      // part of what is in the release and are listed as such - struck
      // through rather than hidden, so "we decided not to" is visible
      // instead of looking like work that was never mentioned.
      //
      // Placed by the SAME rule `partition` uses on the unshelved ones: a
      // quest sits under an epic only if that epic is attached to this
      // release, and is loose otherwise. Testing `epicId === epic.id` alone
      // would drop a shelved quest that names this release from inside an
      // epic that does not - it would match no card and fail the `== null`
      // test for the loose group, and vanish from the page entirely.
      const epicIds = new Set(epics.map((epic) => epic.id));
      const under = (quest: ReleaseQuestRow, epicId: number) =>
        quest.epicId === epicId;
      const loose = (quest: ReleaseQuestRow) =>
        quest.epicId == null || !epicIds.has(quest.epicId);

      return {
        epics: epics.map((epic) => {
          const own = quests.filter((quest) => under(quest, epic.id));
          return {
            id: epic.id,
            number: epic.number,
            title: epic.title,
            status: epic.status,
            dependsOn: epic.dependsOn,
            completed: own.filter((quest) => quest.completedAt != null).length,
            total: own.length,
            quests: [
              ...own,
              ...shelvedQuests.filter((quest) => under(quest, epic.id)),
            ].map(this.contentQuest),
          };
        }),
        looseQuests: [...looseQuests, ...shelvedQuests.filter(loose)].map(
          this.contentQuest,
        ),
      };
    },
  });

  /**
   * {@link getReleaseContents} without the quests of its epics: each epic's
   * two counts come from the database (#Q6391). What `release_get` answers.
   */
  getReleaseOutline = $action({
    path: "/getReleaseOutline/:id",
    method: "GET",
    use: [this.ownsRelease("release:read")],
    schema: {
      params: z.object({ id: z.integer() }),
      response: releaseOutlineSchema,
    },
    handler: async () => this.contents.outlineOf(this.owned.get<Release>()),
  });

  /**
   * One quest as `getReleaseContents` reports it. A method rather than a
   * closure so both call sites above are provably the same projection.
   */
  protected contentQuest = (quest: ReleaseQuestRow) => ({
    id: quest.id,
    shortId: quest.shortId,
    title: quest.title,
    area: quest.area,
    priority: quest.priority,
    dependsOn: quest.dependsOn,
    completedAt: quest.completedAt,
    acceptedAt: quest.acceptedAt,
    shelvedAt: quest.shelvedAt,
    draftAt: quest.draftAt,
  });

  getReleaseChangelog = $action({
    path: "/getReleaseChangelog/:id",
    method: "GET",
    use: [
      this.ownsRelease("release:read"),
      // Same reasoning as `getReleases`: an open release's changelog is
      // recomputed from its contents, so a freshness window hides work that
      // just landed. ETag-only revalidation keeps it cheap.
      $etag({ control: { private: true, noCache: true } }),
    ],
    schema: {
      params: z.object({
        id: z.integer(),
      }),
      response: z.object({
        markdown: z.string(),
        release: releases.schema,
        /**
         * The same entries the markdown lists, in structured form, so the
         * page can render `#ref · title · priority` rows. See
         * `releaseChangelogGroupSchema` for why both projections ship AND
         * why they freeze together.
         */
        groups: z.array(releaseChangelogGroupSchema),
        stats: z.object({
          questCount: z.integer(),
          areaCount: z.integer(),
          contributorCount: z.integer(),
        }),
      }),
    },
    handler: async () => {
      const release = this.owned.get<Release>();

      // A published release renders ENTIRELY from its own row: both
      // projections and the counts, none of them recomputed. The recorder
      // froze the markdown and recomputed the rows, so a quest edited after
      // the close showed a different title in the page than in the `.md`
      // beside it. That asymmetry is deleted rather than ported.
      if (release.releasedAt) {
        const groups = release.changelogGroups ?? [];
        return {
          markdown: release.changelog ?? "",
          release,
          groups,
          stats: {
            questCount: release.completed ?? 0,
            areaCount: groups.length,
            contributorCount: 0,
          },
        };
      }

      const contents = await this.contents.contentsOf(release);
      const { markdown, groups, stats } = this.renderChangelog(
        release,
        contents,
      );
      return { markdown, release, groups, stats };
    },
  });

  /**
   * Trim, then test the tag's shape.
   *
   * The pattern is checked HERE rather than folded into `releaseTagSchema`,
   * for the reason `appNameSchema` writes down: a schema rejection fires
   * before the handler runs, so the handler could not trim first. Unlike an
   * app name the tag is NOT lowercased — see `releaseTagSchema.ts`.
   */
  protected assertTag(raw: string): string {
    const tag = raw.trim();
    if (!RELEASE_TAG_PATTERN.test(tag)) {
      throw new BadRequestError(
        "A release tag may contain letters, digits and interior dots, underscores or hyphens - for example `0.28.0`, `v1.0.0-rc.1` or `demo-1`.",
      );
    }
    return tag;
  }

  /**
   * Refuse anything that would rewrite what a published release shipped.
   * Publishing is final (#Q3836): there is no way past this.
   */
  protected assertOpen(release: Release): void {
    if (release.releasedAt) {
      throw new BadRequestError(
        "This release has been published, and a published release cannot change. Create the next release instead.",
      );
    }
  }

  /**
   * Counted over `ReleaseContentService`, never with a `releaseId` count of
   * its own. A release is mostly a set of EPICS, so a direct-attachment count
   * would report 0/0 for the normal case and disagree with the changelog
   * beside it - which is the exact failure the service exists to prevent.
   *
   * Only ever called at publish time, to stamp the frozen columns.
   */
  protected async computeProgress(release: Release): Promise<{
    completed: number;
    inProgress: number;
    shelved: number;
    total: number;
  }> {
    return this.contents.progressOf(
      release,
      await this.contents.contentsOf(release),
    );
  }

  /**
   * The changelog, both projections at once.
   *
   * Grouped by EPIC first, then by area for the quests belonging to no epic
   * in this release: an epic is a headline, a loose quest is a line item.
   * That is what "you open the release, you have the changelog of epics and
   * quests" means.
   *
   * Only COMPLETED quests appear. A changelog reports what shipped; planned
   * work is in the release without being in its changelog, and the progress
   * rollup is what counts both sides.
   */
  protected renderChangelog(
    release: Release,
    contents: ReleaseContents,
  ): {
    markdown: string;
    groups: ReleaseChangelogGroup[];
    stats: { questCount: number; areaCount: number; contributorCount: number };
  } {
    const shipped = contents.quests.filter(
      (quest) => quest.completedAt != null,
    );
    const groups: ReleaseChangelogGroup[] = [];

    // Epics first, in the order `ReleaseContentService` returns them, which
    // is `number` ascending. An epic with nothing completed in it yet is
    // omitted rather than rendered empty: the changelog is what shipped.
    for (const epic of contents.epics) {
      const own = shipped.filter((quest) => quest.epicId === epic.id);
      if (own.length === 0) continue;
      groups.push({
        kind: "epic",
        name: epic.title,
        ref: epic.number,
        questCount: own.length,
        quests: own.map((quest) => this.changelogEntry(quest)),
      });
    }

    // Then the loose work, by area. `looseQuests` is already the set that
    // belongs to no epic of THIS release, so a quest cannot appear under both
    // an epic heading and an area heading.
    const looseShipped = contents.looseQuests.filter(
      (quest) => quest.completedAt != null,
    );
    const byArea = new Map<string, ReleaseQuestRow[]>();
    for (const quest of looseShipped) {
      const area = quest.area || "Uncategorized";
      if (!byArea.has(area)) byArea.set(area, []);
      byArea.get(area)!.push(quest);
    }
    for (const [name, areaQuests] of byArea) {
      groups.push({
        kind: "area",
        name,
        questCount: areaQuests.length,
        quests: areaQuests.map((quest) => this.changelogEntry(quest)),
      });
    }

    const contributors = new Set<string>();
    for (const quest of shipped) {
      if (quest.completedBy) contributors.add(quest.completedBy);
    }

    const lines: string[] = [];
    lines.push(`# Release ${release.tag ?? release.number}: ${release.title}`);
    lines.push("");

    if (release.description) {
      lines.push(release.description);
      lines.push("");
    }

    lines.push(
      `> ${shipped.length} quest(s) shipped across ${groups.length} section(s) by ${contributors.size} member(s)`,
    );
    lines.push("");

    for (const group of groups) {
      lines.push(
        group.kind === "epic"
          ? `## ${group.ref != null ? formatReference("epic", group.ref) : ""} ${group.name}`
          : `## ${group.name}`,
      );
      lines.push("");
      for (const quest of group.quests) {
        const priority =
          quest.priority !== "optional" ? ` [${quest.priority}]` : "";
        lines.push(`- ${quest.title}${priority}`);
      }
      lines.push("");
    }

    return {
      markdown: lines.join("\n"),
      groups,
      stats: {
        questCount: shipped.length,
        areaCount: groups.length,
        contributorCount: contributors.size,
      },
    };
  }

  protected changelogEntry(
    quest: ReleaseQuestRow,
  ): ReleaseChangelogGroup["quests"][0] {
    return {
      shortId: quest.shortId,
      title: quest.title,
      priority: quest.priority,
    };
  }
}
