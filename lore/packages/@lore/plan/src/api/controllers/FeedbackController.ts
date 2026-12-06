import { sigilScrubUrl } from "@alepha/lore/sigil";
import {
  $ownsProject,
  BoundParameters,
  CommentService,
  LoreAudits,
  ProjectController,
  ProjectSecurityService,
} from "@lore/core/api";
import {
  comments,
  type Project,
  projects,
  type User,
  users,
} from "@lore/core/schemas";
import { displayName } from "@lore/core/web";
import { $inject, Alepha, z } from "alepha";
import { FileService, files } from "alepha/api/files";
import { RankService } from "alepha/api/organizations";
import { DateTimeProvider } from "alepha/datetime";
import { $repository, $sequence, db, pageQuerySchema } from "alepha/orm";
import { $secure } from "alepha/security";
import {
  $action,
  BadRequestError,
  ConflictError,
  ForbiddenError,
  HttpError,
  NotFoundError,
  okSchema,
} from "alepha/server";
import { FileSystemProvider } from "alepha/system";

import { type Feedback, feedback } from "../entities/feedback.ts";
import type { Quest } from "../entities/quests.ts";
import { workRelations } from "../relations/workRelations.ts";
import { feedbackBodySchema } from "../schemas/feedbackBodySchema.ts";
import {
  type FeedbackResource,
  feedbackResourceSchema,
} from "../schemas/feedbackResourceSchema.ts";
import type { FeedbackSource } from "../schemas/feedbackSourceSchema.ts";
import { newestFeedbackTrail } from "../schemas/feedbackTrailSchema.ts";
import {
  type MyFeedbackResource,
  myFeedbackResourceSchema,
} from "../schemas/myFeedbackResourceSchema.ts";
import {
  type TrustedReporterResource,
  trustedReporterResourceSchema,
} from "../schemas/trustedReporterResourceSchema.ts";
import { FeedbackNotifier } from "../services/FeedbackNotifier.ts";
import { FeedbackRateLimiter } from "../services/FeedbackRateLimiter.ts";
import { FeedbackTrustedReporters } from "../services/FeedbackTrustedReporters.ts";
import { PlanCommentSubjects } from "../services/PlanCommentSubjects.ts";
import { WorkBuckets } from "../services/WorkBuckets.ts";
import { WorkEventSources } from "../services/WorkEventSources.ts";

/**
 * A feedback row carrying the relations a resource needs, as `include`
 * returns them.
 *
 * Written out rather than inferred so the mappers below state their input
 * instead of inheriting it from whichever call site was edited last.
 */
type FeedbackWithRelations = Feedback & {
  reporter?: User;
  truster?: User;
  linkedQuests: Array<Quest>;
};

type MyFeedbackWithRelations = FeedbackWithRelations & {
  project?: Project;
};

/**
 * Feedback endpoints. All endpoints require authentication — there is no
 * anonymous / embed-token path. External "report a bug" links are expected to
 * be plain `<a href="/p/:id/request?path=...">` anchors that drop the user on
 * the in-app request form after a one-tap Google login.
 */
export class FeedbackController {
  protected readonly eventSources = $inject(WorkEventSources);
  protected feedback = $repository(feedback);
  /**
   * The same table, with `include`. Reads that need a feedback row's
   * reporter, project or linked quests go through this one, so the join
   * happens in the statement instead of in three follow-up queries and three
   * Maps.
   */
  protected feedbackWith = $repository(workRelations, "feedback");
  protected projects = $repository(projects);
  protected users = $repository(users);
  protected fileRepo = $repository(files);
  protected comments = $repository(comments);
  protected commentService = $inject(CommentService);

  /**
   * What every feedback read needs alongside the row itself. Declared once so
   * the four entry points cannot drift apart -- they all feed the same mapper.
   */
  protected static readonly withRelations = {
    reporter: true,
    truster: true,
    linkedQuests: { orderBy: { column: "createdAt", direction: "asc" } },
  } as const;

  /**
   * ...plus the owning project, for the reporter's cross-project list.
   */
  protected static readonly withRelationsAndProject = {
    ...FeedbackController.withRelations,
    project: true,
  } as const;
  protected readonly ranks = $inject(RankService);
  protected readonly alepha = $inject(Alepha);

  protected rateLimiter = $inject(FeedbackRateLimiter);
  protected bound = $inject(BoundParameters);
  protected audits = $inject(LoreAudits);
  protected dateTime = $inject(DateTimeProvider);
  protected reporterNotifier = $inject(FeedbackNotifier);
  protected security = $inject(ProjectSecurityService);
  protected fileService = $inject(FileService);
  protected fileSystem = $inject(FileSystemProvider);
  protected trustedReporters = $inject(FeedbackTrustedReporters);

  /**
   * Per-project sequence for `feedback.shortId`. Used in MCP responses and
   * UI display so reporters can reference "feedback #5 in Lore".
   *
   * Renamed from `petitionShortId` in the 2026-08 great rename. `$sequence`
   * keys its counter on the property name, so the migration carries an
   * `UPDATE alepha_sequences SET name = 'feedbackShortId' WHERE name =
   * 'petitionShortId'` — without it every existing project restarts at 1
   * and collides with its own history. Renaming this property again needs
   * the same treatment.
   */
  protected feedbackShortId = $sequence();

  /**
   * The bucket, declared on `WorkBuckets` so that this controller holds no boot
   * primitive and stays pure (#Q3404): a `$storage` is looked up by name on
   * every upload, so it must exist at boot.
   */
  protected readonly buckets = $inject(WorkBuckets);

  public get attachmentBucket() {
    return this.buckets.feedbackAttachments;
  }

  /**
   * Submit feedback for a project. Any logged-in Lore user can submit so
   * long as the target project has the **Support** capability
   * (`assertFeedbackOpen`). Membership is NOT required - feedback is
   * explicitly the "outside-the-team feedback channel", and the capability
   * switch on Settings is the project owner's only opt-in/out lever.
   *
   * The per-user daily rate limit applies only to NON-members: owners and
   * members belong to the project and submit without limit. Exceeding the
   * limit yields a 429 (whose message survives to the client), not a 500.
   */
  submitFeedback = $action({
    use: [$secure()],
    method: "POST",
    path: "/projects/:projectId/feedback",
    schema: {
      params: z.object({ projectId: z.integer() }),
      body: feedbackBodySchema,
      response: z.object({ id: z.integer(), shortId: z.integer() }),
    },
    handler: async ({ params, body, user }) => {
      await this.assertFeedbackOpen(params.projectId);

      // The feedback rate limit only throttles outsiders - feedback is the
      // "outside-the-team feedback channel". A member whose rank reads the
      // inbox submits without limit; membership alone is not enough, since
      // anyone can join an open project as a viewer (#Q3648).
      // The same line decides who is outside the team (#Q3987): a reporter
      // whose rank does not read the inbox writes untrusted feedback, marked
      // now and never cleared.
      const insider = await this.security.holds(
        params.projectId,
        user.id,
        "feedback:read",
      );
      if (!insider) {
        await this.rateLimiter.assertFeedbackAllowed(user.id);
      }

      const limits = this.rateLimiter.options();
      const attachments = body.attachments ?? [];
      if (attachments.length > limits.maxAttachmentsPerFeedback) {
        throw new BadRequestError(
          `Too many attachments (max ${limits.maxAttachmentsPerFeedback})`,
        );
      }

      if (attachments.length > 0) {
        await this.assertAttachmentsBelongToUser(attachments, user.id);
      }

      // A reporter the project trusts (#Q4725): the item stays `untrusted`,
      // Lore's fact of origin, and arrives trusted, by the member who
      // trusted its reporter.
      const trustedReporter = insider
        ? undefined
        : await this.trustedReporters.find(params.projectId, user.id);

      const shortId = await this.feedbackShortId.next(String(params.projectId));

      const created = await this.eventSources.submit({
        projectId: params.projectId,
        shortId,
        reporterUserId: user.id,
        title: body.title.slice(0, 200),
        description: body.description.slice(0, 10_000),
        status: "pending",
        attachments,
        tags: (body.tags ?? []).slice(0, 20),
        source: this.scrubSource(body.source),
        untrusted: !insider,
        ...(trustedReporter
          ? {
              trustedAt: this.dateTime.nowISOString(),
              ...(trustedReporter.trustedBy
                ? { trustedBy: trustedReporter.trustedBy }
                : {}),
            }
          : {}),
      });

      await this.audits.feedback.logSuccess("create", {
        ...this.audits.actor(user),
        ...this.audits.scope(params.projectId),
        resourceType: "feedback",
        resourceId: String(created.shortId),
        description: created.title,
        metadata: { id: created.id },
      });

      return { id: created.id, shortId: created.shortId };
    },
  });

  /**
   * The projects the caller may file a feedback into from another project's
   * room or page (#Q3971): the ones they belong to, unarchived, with Support
   * (`plan.feedback`) on. What `feedback_targets` lists and `feedback_submit`
   * checks, so the model is given these and nothing wider than them.
   */
  listFeedbackTargets = $action({
    use: [$secure()],
    method: "GET",
    path: "/feedback/targets",
    description:
      "The projects the caller belongs to that accept feedback, by id, slug and title.",
    schema: {
      response: z.array(
        z.object({ id: z.integer(), slug: z.text(), title: z.text() }),
      ),
    },
    handler: async ({ user }) => {
      // Resolved where it is called: a field would create it at boot.
      const mine = await this.alepha
        .inject(ProjectController)
        .listProjectsOf(user.id);
      const open = await Promise.all(
        mine
          .filter((it) => !it.archivedAt)
          .map(async (it) => ({
            project: it,
            open: this.security.capabilityOption(
              await this.security.capabilitiesOf(it.id),
              "plan",
              "feedback",
            ),
          })),
      );
      return open
        .filter((it) => it.open)
        .map(({ project }) => ({
          id: project.id,
          slug: project.slug,
          title: project.title,
        }));
    },
  });

  /**
   * Strips query strings and fragments from the two URL fields of an embedded
   * submission, before they reach a record that every project member can read
   * and that survives the retention sweep once resolved.
   *
   * The sigil button scrubs both before the popup even opens, so this is the
   * second line rather than the fix. It has to exist all the same: an older
   * sigil bundle sits on pages this app cannot redeploy, and every field of
   * `source` is attacker-controlled regardless of what the button does. Same
   * reasoning, and the same helper, as an error's `sourceUrl`.
   */
  protected scrubSource(
    source: FeedbackSource | undefined,
  ): FeedbackSource | undefined {
    if (!source) return source;
    return {
      ...source,
      hostUrl: sigilScrubUrl(source.hostUrl),
      hostPath: sigilScrubUrl(source.hostPath),
      // An older sigil bundle sends longer lists: kept to the newest.
      ...(source.trail ? { trail: newestFeedbackTrail(source.trail) } : {}),
    };
  }

  /**
   * Minimal public project info for the feedback request page. The page is
   * a top-level route (not under the `project` layout) so it has no project
   * data — and it must work for non-members. Gated EXACTLY like
   * `submitFeedback`: any logged-in user, but only when the project has the
   * feedback module on. Returns the title + icon needed to render the
   * "you're submitting to X" header, plus the two attachment limits the form
   * has to state.
   *
   * The limits are here rather than hardcoded in the browser because the form
   * *quotes them to the user* ("max 10 MB each, up to 10 files") while the
   * server enforces them from `feedbackOptionsAtom` — which is `serverOnly`
   * and overridable per deployment. Three copies of the same number (the
   * atom, the client constant, the sentence) is two too many: whichever
   * deployment tunes the atom would have had the form confidently quote the
   * wrong cap, and the user would only discover it on a rejected upload.
   */
  /**
   * Addressed by **slug**, unlike every other endpoint on this controller.
   *
   * The request form at `/:projectSlug/request` is the one project surface
   * that sits outside the `project` route layout — it has to stay reachable
   * without membership, so it never runs that layout's loader and has no
   * `currentProjectAtom` to read an id from. This endpoint is the page's only
   * way to turn the slug in its URL into the integer `projectId` that
   * `submitFeedback` and `uploadFeedbackAttachment` still take; both of those
   * are unchanged.
   *
   * Still `$secure()` and still gated on `assertFeedbackOpen`, so the
   * disclosure surface is unchanged in kind — an id probe became a slug probe.
   */
  feedbackContext = $action({
    use: [$secure()],
    method: "GET",
    path: "/projects/by-slug/:slug/feedback/context",
    schema: {
      params: z.object({ slug: z.string() }),
      response: z.object({
        /**
         * The integer id the submit and attachment-upload endpoints take.
         * Returned here because the page has no other way to learn it.
         */
        projectId: z.integer(),
        title: z.string(),
        icon: z.union([z.uuid(), z.null()]).optional(),
        maxAttachments: z.integer(),
        maxFileSizeMb: z.integer(),
      }),
    },
    handler: async ({ params }) => {
      // Soft-deleted rows are filtered out by the repository, and a rename
      // frees the old slug — so neither a deleted nor a renamed project
      // answers on a stale URL.
      const found = await this.projects.findOne({
        where: { slug: { eq: params.slug } },
      });
      if (!found) {
        throw new NotFoundError("Project not found");
      }

      const project = await this.assertFeedbackOpen(found.id);
      const limits = this.rateLimiter.options();
      return {
        projectId: project.id,
        title: project.title,
        icon: project.icon ?? null,
        maxAttachments: limits.maxAttachmentsPerFeedback,
        maxFileSizeMb: Math.floor(limits.maxFileSizeBytes / (1024 * 1024)),
      };
    },
  });

  /**
   * Upload a single attachment for a future feedback. Returns a file id that
   * the client passes back in `submit.body.attachments`. Per-user daily upload
   * rate limit applies. MIME + extension are both checked against the
   * `feedbackOptionsAtom` whitelist.
   */
  uploadFeedbackAttachment = $action({
    use: [$secure()],
    method: "POST",
    path: "/projects/:projectId/feedback/attachments",
    schema: {
      params: z.object({ projectId: z.integer() }),
      body: z.object({
        // The bucket's cap, so the framework's 5 MB multipart default does
        // not refuse first; `maxFileSizeBytes` is checked in the handler.
        file: z.file({
          maxBytes: WorkBuckets.FEEDBACK_MAX_SIZE_MB * 1024 * 1024,
        }),
      }),
      response: z.object({
        id: z.uuid(),
        name: z.string(),
        size: z.number(),
        mimeType: z.string(),
      }),
    },
    handler: async ({ params, body, user }) => {
      await this.assertFeedbackOpen(params.projectId);
      // Exempt from the upload throttle on the same permission as
      // submitFeedback - the limit is an outsider control (#Q3648).
      if (
        !(await this.security.holds(params.projectId, user.id, "feedback:read"))
      ) {
        await this.rateLimiter.assertAttachmentAllowed(user.id);
      }

      const limits = this.rateLimiter.options();
      const file = body.file;

      if (file.size > limits.maxFileSizeBytes) {
        throw new BadRequestError(
          `File too large (max ${Math.round(limits.maxFileSizeBytes / 1024 / 1024)} MB)`,
        );
      }

      if (!limits.allowedMimeTypes.includes(file.type)) {
        throw new BadRequestError(`File type not allowed: ${file.type}`);
      }

      const ext = this.extractExtension(file.name);
      if (!ext || !limits.allowedExtensions.includes(ext)) {
        throw new BadRequestError(`File extension not allowed: .${ext ?? ""}`);
      }

      const buffer = Buffer.from(await file.arrayBuffer());
      const reusable = this.fileSystem.createFile({
        buffer,
        name: file.name,
        type: file.type,
      });

      const stored = await this.attachmentBucket.upload(reusable, {
        // Stamp the uploader so `assertAttachmentsBelongToUser` can verify
        // the claim at submit time — without it `creator` is null and every
        // attachment claim is rejected as "invalid".
        user,
      });

      return {
        id: stored.id,
        name: stored.name,
        size: stored.size,
        mimeType: stored.mimeType,
      };
    },
  });

  /**
   * List feedback for a project, filtered by status. Readable by any
   * project member; triage (accept/reject/remove) stays owner-only.
   */
  listFeedback = $action({
    use: [$ownsProject({ param: "projectId", requires: "feedback:read" })],
    method: "GET",
    path: "/projects/:projectId/feedback",
    schema: {
      params: z.object({ projectId: z.integer() }),
      query: z.object({
        status: z
          .enum(["pending", "accepted", "rejected", "all"])
          .meta({ mode: "text" })
          .optional(),
        /**
         * How many rows this page holds. Ten by default, fifty at most.
         *
         * The list is what pays the D1 bill and what tripped the
         * 100-parameter ceiling (#1730): `toResources` binds every row's
         * attachment ids, so an unbounded list scales its statement with the
         * inbox. Project 1 had 106 accepted rows rendering at once.
         */
        limit: z.integer().min(1).max(50).optional(),
        /**
         * Where this page starts. Offset rather than a keyset cursor: the
         * order is `createdAt` desc on a table one project writes to by hand,
         * so the drift a cursor protects against needs a human filing
         * feedback between two clicks of "Show more". Offset costs one
         * parameter and no new index.
         */
        offset: z.integer().min(0).optional(),
      }),
      response: z.object({
        items: z.array(feedbackResourceSchema),
        /**
         * Whether another page exists. Derived by over-fetching one row
         * rather than by a second `COUNT(*)`, so paging costs one query.
         */
        hasMore: z.boolean(),
      }),
    },
    handler: async ({ params, query, user }) => {
      const status = query.status ?? "pending";
      const limit = query.limit ?? 10;
      const offset = query.offset ?? 0;
      const where = this.feedback.createQueryWhere();
      where.projectId = { eq: params.projectId };
      if (status !== "all") {
        where.status = { eq: status };
      }

      // `limit + 1`: the extra row is never returned, it only answers
      // "is there another page".
      const rows = await this.feedbackWith.findMany({
        where,
        orderBy: [{ column: "createdAt", direction: "desc" }],
        include: FeedbackController.withRelations,
        limit: limit + 1,
        offset,
      });

      const hasMore = rows.length > limit;

      return {
        items: await this.toResources(hasMore ? rows.slice(0, limit) : rows),
        hasMore,
      };
    },
  });

  /**
   * How many feedback rows a project holds in one state, for the sidebar
   * badge.
   *
   * Its own endpoint because `listFeedback` is paged now: the badge used to
   * read `items.length` off the list, which after paging would have counted
   * a page and reported "10" over an inbox of 106. Mirrors
   * `countOpenProjectErrors` / `countOpenQuests`.
   */
  countFeedback = $action({
    use: [$ownsProject({ param: "projectId", requires: "feedback:read" })],
    method: "GET",
    path: "/projects/:projectId/feedback/count",
    schema: {
      params: z.object({ projectId: z.integer() }),
      query: z.object({
        status: z
          .enum(["pending", "accepted", "rejected", "all"])
          .meta({ mode: "text" })
          .optional(),
      }),
      response: z.object({
        count: z.integer(),
        /**
         * Pending items written outside the team that no member trusted yet
         * (#Q4216): no agent reads them, so the inbox says they wait.
         */
        awaitingTrust: z.integer(),
      }),
    },
    handler: async ({ params, query, user }) => {
      const status = query.status ?? "pending";
      const where = this.feedback.createQueryWhere();
      where.projectId = { eq: params.projectId };
      if (status !== "all") {
        where.status = { eq: status };
      }

      // `columns: ["id"]` so the count never drags a row's body, its
      // attachments or its relations back with it.
      const rows = await this.feedback.findMany({
        where,
        columns: ["id", "status", "untrusted", "trustedAt"],
      });

      return {
        count: rows.length,
        awaitingTrust: rows.filter(
          (it) => it.status === "pending" && it.untrusted && !it.trustedAt,
        ).length,
      };
    },
  });

  /**
   * Fetch a single feedback by id, scoped to its project. Readable by
   * any project member.
   */
  getFeedback = $action({
    use: [$ownsProject({ param: "projectId", requires: "feedback:read" })],
    method: "GET",
    path: "/projects/:projectId/feedback/:feedbackId",
    schema: {
      params: z.object({
        projectId: z.integer(),
        feedbackId: z.integer(),
      }),
      response: feedbackResourceSchema,
    },
    handler: async ({ params, user }) => {
      const feedback = await this.loadFeedback(
        params.projectId,
        params.feedbackId,
      );
      const [resource] = await this.toResources([feedback]);
      return resource;
    },
  });

  /**
   * Fetch a single feedback item by the per-project `shortId` a `#P120`
   * reference carries (epic #32). Readable by any project member; backs the
   * wiki-link hover card, which knows the number and nothing else.
   */
  getFeedbackByShortId = $action({
    use: [$ownsProject({ param: "projectId", requires: "feedback:read" })],
    method: "GET",
    path: "/projects/:projectId/feedback/by-short-id/:shortId",
    schema: {
      params: z.object({
        projectId: z.integer(),
        shortId: z.integer(),
      }),
      response: feedbackResourceSchema,
    },
    handler: async ({ params, user }) => {
      const row = await this.feedbackWith.findOne({
        where: {
          shortId: { eq: params.shortId },
          projectId: { eq: params.projectId },
        },
        include: FeedbackController.withRelations,
      });
      if (!row) {
        throw new NotFoundError("Feedback not found");
      }
      const [resource] = await this.toResources([row]);
      return resource;
    },
  });

  /**
   * Every feedback item of the project as `{ shortId, title, status }`, for
   * the wiki-link resolver: a body carrying `[[#P120]]` needs the title of
   * item 120 to render it, and the paged inbox above cannot answer for an
   * item on a page it never loaded. Three columns, no relations and no
   * attachments, so the cost is one narrow query however large the inbox.
   */
  listFeedbackRefs = $action({
    use: [$ownsProject({ param: "projectId", requires: "feedback:read" })],
    method: "GET",
    path: "/projects/:projectId/feedback/refs",
    schema: {
      params: z.object({ projectId: z.integer() }),
      response: z.array(
        z.object({
          shortId: z.integer(),
          title: z.string(),
          status: feedback.schema.shape.status,
        }),
      ),
    },
    handler: async ({ params, user }) => {
      const rows = await this.feedback.findMany({
        where: { projectId: { eq: params.projectId } },
        columns: ["shortId", "title", "status"],
        orderBy: [{ column: "shortId", direction: "desc" }],
      });
      return rows.map((r) => ({
        shortId: r.shortId,
        title: r.title,
        status: r.status,
      }));
    },
  });

  /**
   * Read a single feedback attachment's bytes (base64) plus its metadata.
   * Project-member gated, with an IDOR guard: the `attachmentId` must be one
   * of that feedback row's own `attachments`, or one carried by a comment in
   * its thread. Backs the
   * `feedback_attachment_get` MCP tool, which wraps the bytes into an MCP
   * `image` content block so an agent can actually see the screenshot. The
   * 10 MB upload cap bounds the base64 payload (~13.4 MB), as the quest
   * attachment bucket's same cap does for `quest_attachment_get`.
   *
   * ⚠️ Gated on `feedback:triage`, not `feedback:read` alone: an attachment
   * is the end user's own data (a screenshot of their screen), read to
   * triage the report, and it is the same rule the file route applies to
   * this bucket (`WorkFileAccess`). Reading the report's text stays
   * `feedback:read`.
   */
  getFeedbackAttachment = $action({
    use: [
      $ownsProject({
        param: "projectId",
        requires: ["feedback:read", "feedback:triage"],
      }),
    ],
    method: "GET",
    path: "/projects/:projectId/feedback/:feedbackId/attachments/:attachmentId",
    schema: {
      params: z.object({
        projectId: z.integer(),
        feedbackId: z.integer(),
        attachmentId: z.uuid(),
      }),
      response: z.object({
        id: z.uuid(),
        name: z.string(),
        mimeType: z.string(),
        size: z.number(),
        data: z.string().describe("Base64-encoded file bytes."),
      }),
    },
    handler: async ({ params, user }) => {
      const feedback = await this.loadFeedback(
        params.projectId,
        params.feedbackId,
      );

      // IDOR guard: only attachments that belong to THIS feedback are
      // readable — a member can't read an arbitrary file id this way.
      // A comment's files count as the item's: the thread is part of it.
      if (
        !(feedback.attachments ?? []).includes(params.attachmentId) &&
        !(await this.commentCarries(feedback.id, params.attachmentId))
      ) {
        throw new NotFoundError("Attachment not found on this feedback");
      }

      const file = await this.fileRepo.findOne({
        where: { id: { eq: params.attachmentId } },
      });
      if (!file) {
        throw new NotFoundError("Attachment file missing");
      }

      // `$storage.download` takes the file row (or its id) and resolves the
      // blob itself — `blobId` is an internal storage detail now. Passing the
      // already-loaded row avoids a second lookup.
      const blob = await this.attachmentBucket.download(file);
      const data = Buffer.from(await blob.arrayBuffer()).toString("base64");

      return {
        id: file.id,
        name: file.name,
        mimeType: file.mimeType,
        size: file.size,
        data,
      };
    },
  });

  /**
   * Trust an untrusted, pending item (#Q4216): a member read it and confirms
   * an agent may now read it too. Recorded once, with who and when; the
   * `untrusted` marker itself stays, so the item still says where it came
   * from. From then on it is triaged like a team-written item.
   *
   * ⚠️ **A signed-in session only** (`sessionOnly`): an API key, a job key
   * and the MCP are refused with a 403. This is a deliberate exception to
   * "the MCP and the CLI cover everything": the rule is that a human reads an
   * outside report before any agent does, and an agent that could trust an
   * item would undo it. No MCP tool and no CLI command calls this.
   */
  trustFeedback = $action({
    use: [
      $ownsProject({
        param: "projectId",
        requires: "feedback:triage",
        secure: { sessionOnly: true },
      }),
    ],
    method: "POST",
    path: "/projects/:projectId/feedback/:feedbackId/trust",
    schema: {
      params: z.object({
        projectId: z.integer(),
        feedbackId: z.integer(),
      }),
      response: z.object({
        trustedAt: z.datetime(),
        trustedBy: z.uuid().optional(),
      }),
    },
    handler: async ({ params, user }) => {
      await this.security.assertCapability(params.projectId, "plan", {
        option: "feedback",
        action: "trust feedback",
      });
      const item = await this.loadFeedback(params.projectId, params.feedbackId);
      if (!item.untrusted) {
        throw new BadRequestError(
          `Feedback ${item.shortId} was written by the team: it needs no trust`,
        );
      }
      if (item.status !== "pending") {
        throw new BadRequestError(
          `Feedback ${item.shortId} is ${item.status}: only a pending item is trusted`,
        );
      }
      if (item.trustedAt) {
        return {
          trustedAt: item.trustedAt,
          trustedBy: item.trustedBy ?? undefined,
        };
      }
      const trustedAt = this.dateTime.nowISOString();
      // With `feedback.trusted` (#Q4227): a triage automation hears it. A
      // trust that landed in between is the answer.
      try {
        await this.eventSources.trustFeedback(item, user.id, trustedAt);
      } catch (error) {
        if (!(error instanceof ConflictError)) throw error;
        const won = await this.loadFeedback(
          params.projectId,
          params.feedbackId,
        );
        return {
          trustedAt: won.trustedAt ?? trustedAt,
          trustedBy: won.trustedBy ?? undefined,
        };
      }
      await this.audits.feedback.logSuccess("trust", {
        ...this.audits.actor(user),
        ...this.audits.scope(params.projectId),
        resourceType: "feedback",
        resourceId: String(item.shortId),
        description: item.title,
        metadata: { id: item.id },
      });
      return { trustedAt, trustedBy: user.id };
    },
  });

  /**
   * Trust the reporter of an untrusted item (#Q4725): rather than one item,
   * the person. Their pending untrusted items in this project are trusted
   * now, each recorded as `trustFeedback` records one (who, when, and a
   * `feedback.trusted` event), and what they submit later arrives trusted
   * (`submitFeedback`). Per project: they stay an outsider everywhere else.
   *
   * ⚠️ **A signed-in session only**, like `trustFeedback` and for the same
   * reason: a human decides what outside text an agent reads. No MCP tool
   * and no CLI command calls this.
   */
  trustReporter = $action({
    use: [
      $ownsProject({
        param: "projectId",
        requires: "feedback:triage",
        secure: { sessionOnly: true },
      }),
    ],
    method: "POST",
    path: "/projects/:projectId/feedback/:feedbackId/trust-reporter",
    schema: {
      params: z.object({
        projectId: z.integer(),
        feedbackId: z.integer(),
      }),
      response: z.object({
        userId: z.uuid(),
        /**
         * How many of the reporter's pending items this call trusted.
         */
        trustedItems: z.integer(),
      }),
    },
    handler: async ({ params, user }) => {
      await this.security.assertCapability(params.projectId, "plan", {
        option: "feedback",
        action: "trust a reporter",
      });
      const item = await this.loadFeedback(params.projectId, params.feedbackId);
      if (!item.untrusted || !item.reporterUserId) {
        throw new BadRequestError(
          `Feedback ${item.shortId} was written by the team: its reporter needs no trust`,
        );
      }
      const reporterId = item.reporterUserId;
      const { created } = await this.trustedReporters.trust(
        params.projectId,
        reporterId,
        user.id,
      );

      const pending = await this.feedback.findMany({
        where: {
          projectId: { eq: params.projectId },
          reporterUserId: { eq: reporterId },
          status: { eq: "pending" },
          untrusted: { eq: true },
          trustedAt: { isNull: true },
        },
        orderBy: [{ column: "shortId", direction: "asc" }],
      });
      const trusted: number[] = [];
      try {
        for (const row of pending) {
          try {
            await this.eventSources.trustFeedback(
              row,
              user.id,
              this.dateTime.nowISOString(),
            );
            trusted.push(row.shortId);
          } catch (error) {
            // Trusted by somebody else in between: already what was asked.
            if (!(error instanceof ConflictError)) throw error;
          }
        }
      } finally {
        // Written even when the sweep failed halfway: the trust and the
        // items it reached are on the record either way.
        if (created || trusted.length > 0) {
          await this.audits.feedback.logSuccess("trust-reporter", {
            ...this.audits.actor(user),
            ...this.audits.scope(params.projectId),
            resourceType: "feedback",
            resourceId: String(item.shortId),
            description: item.title,
            metadata: { userId: reporterId, trusted },
          });
        }
      }
      return { userId: reporterId, trustedItems: trusted.length };
    },
  });

  /**
   * The project's trusted reporters (#Q4725), for Plan > Feedback in the
   * settings, where a member withdraws one.
   */
  listTrustedReporters = $action({
    use: [$ownsProject({ param: "projectId", requires: "feedback:triage" })],
    method: "GET",
    path: "/projects/:projectId/feedback/trusted-reporters",
    schema: {
      params: z.object({ projectId: z.integer() }),
      response: z.array(trustedReporterResourceSchema),
    },
    handler: async ({ params }) => {
      await this.security.assertCapability(params.projectId, "plan", {
        option: "feedback",
        action: "list trusted reporters",
      });
      const rows = await this.trustedReporters.list(params.projectId);
      if (rows.length === 0) return [];
      const ids = [
        ...new Set(
          rows.flatMap((it) =>
            it.trustedBy ? [it.userId, it.trustedBy] : [it.userId],
          ),
        ),
      ];
      const people = new Map(
        (await this.users.findMany({ where: { id: { inArray: ids } } })).map(
          (it) => [it.id, it],
        ),
      );
      return rows.map((row): TrustedReporterResource => {
        const reporter = people.get(row.userId);
        const truster = row.trustedBy ? people.get(row.trustedBy) : undefined;
        return {
          userId: row.userId,
          name: reporter ? this.nameOf(reporter) : undefined,
          username: reporter?.username ?? undefined,
          picture: reporter?.picture ?? undefined,
          trustedAt: row.createdAt,
          ...(truster
            ? { trustedBy: { id: truster.id, name: this.nameOf(truster) } }
            : {}),
        };
      });
    },
  });

  /**
   * A person's name as the inbox shows it (#Q3886), with no fallback: the
   * page supplies its own for a user without one.
   */
  protected nameOf(user: User): string | undefined {
    return (
      displayName({ firstName: user.firstName, lastName: user.lastName }, "") ||
      undefined
    );
  }

  /**
   * Withdraw a reporter's trust (#Q4725): what they submit from now on is
   * untrusted again, until a member trusts it. The items already trusted
   * stay trusted. A signed-in session only, like the trust itself.
   */
  untrustReporter = $action({
    use: [
      $ownsProject({
        param: "projectId",
        requires: "feedback:triage",
        secure: { sessionOnly: true },
      }),
    ],
    method: "DELETE",
    path: "/projects/:projectId/feedback/trusted-reporters/:userId",
    schema: {
      params: z.object({ projectId: z.integer(), userId: z.uuid() }),
      response: okSchema,
    },
    handler: async ({ params, user }) => {
      await this.security.assertCapability(params.projectId, "plan", {
        option: "feedback",
        action: "withdraw a reporter's trust",
      });
      const removed = await this.trustedReporters.untrust(
        params.projectId,
        params.userId,
      );
      if (!removed) {
        throw new NotFoundError("This reporter is not trusted in the project");
      }
      await this.audits.feedback.logSuccess("untrust-reporter", {
        ...this.audits.actor(user),
        ...this.audits.scope(params.projectId),
        resourceType: "user",
        resourceId: params.userId,
        metadata: { userId: params.userId },
      });
      return { ok: true };
    },
  });

  /**
   * Accept a feedback item — owner declares the request valid. Status flips
   * `pending → accepted`; quests are created separately via the regular
   * `createQuest` flow, passing `feedbackId` so the spawned work links back
   * to this feedback item. A single feedback item can spawn many quests.
   *
   * Owner-only.
   */
  acceptFeedback = $action({
    use: [$ownsProject({ param: "projectId", requires: "feedback:triage" })],
    method: "POST",
    path: "/projects/:projectId/feedback/:feedbackId/accept",
    schema: {
      params: z.object({
        projectId: z.integer(),
        feedbackId: z.integer(),
      }),
      response: okSchema,
    },
    handler: async ({ params, user }) => {
      // Triage is Feedback's, an option of Plan. Gated by hand: this controller still checks
      // membership in its handlers, and porting fifty of those is its own
      // quest.
      await this.security.assertCapability(params.projectId, "plan", {
        option: "feedback",
        action: "accept feedback",
      });
      const feedback = await this.loadFeedback(
        params.projectId,
        params.feedbackId,
      );

      if (feedback.status !== "pending") {
        throw new BadRequestError("Feedback already triaged");
      }

      await this.feedback.updateById(feedback.id, {
        status: "accepted",
        triagedAt: this.dateTime.nowISOString(),
        triagedBy: user.id,
      });

      // A triage decision, which is the owner's judgement rather than a data
      // change: the row survives either way, and what is worth recording is
      // who decided and when.
      await this.audits.feedback.logSuccess("accept", {
        ...this.audits.actor(user),
        ...this.audits.scope(params.projectId),
        resourceType: "feedback",
        // The shortId, not the row id: it is what the inbox addresses a
        // feedback item by, so the row carries a link rather than a uuid.
        resourceId: String(feedback.shortId),
        description: feedback.title,
        metadata: { id: feedback.id },
      });

      // ⚠️ AFTER the audit, and never behind a condition on it. The reporter
      // learning what happened IS the decision reaching them: before this,
      // accept and reject both completed in silence and the only way to find
      // out was to come back and look (feedback #P2165).
      await this.reporterNotifier.triaged({
        feedback,
        outcome: "accepted",
        actorId: user.id,
      });

      return { ok: true };
    },
  });

  /**
   * Reject a feedback item — soft state transition, the row remains for
   * audit. Owner-only.
   */
  rejectFeedback = $action({
    use: [$ownsProject({ param: "projectId", requires: "feedback:triage" })],
    method: "POST",
    path: "/projects/:projectId/feedback/:feedbackId/reject",
    schema: {
      params: z.object({
        projectId: z.integer(),
        feedbackId: z.integer(),
      }),
      response: okSchema,
    },
    handler: async ({ params, user }) => {
      // Triage is Feedback's, an option of Plan. Gated by hand: this controller still checks
      // membership in its handlers, and porting fifty of those is its own
      // quest.
      await this.security.assertCapability(params.projectId, "plan", {
        option: "feedback",
        action: "reject feedback",
      });
      const feedback = await this.loadFeedback(
        params.projectId,
        params.feedbackId,
      );

      // The same refusal as `acceptFeedback`. Rejecting an accepted item would
      // strand its linked quests, which the panel hides on a rejected one.
      if (feedback.status !== "pending") {
        throw new BadRequestError("Feedback already triaged");
      }

      await this.feedback.updateById(feedback.id, {
        status: "rejected",
        triagedAt: this.dateTime.nowISOString(),
        triagedBy: user.id,
      });

      await this.audits.feedback.logSuccess("reject", {
        ...this.audits.actor(user),
        ...this.audits.scope(params.projectId),
        resourceType: "feedback",
        // The shortId, not the row id: it is what the inbox addresses a
        // feedback item by, so the row carries a link rather than a uuid.
        resourceId: String(feedback.shortId),
        description: feedback.title,
        metadata: { id: feedback.id },
      });

      // ⚠️ AFTER the audit, and never behind a condition on it. The reporter
      // learning what happened IS the decision reaching them: before this,
      // accept and reject both completed in silence and the only way to find
      // out was to come back and look (feedback #P2165).
      await this.reporterNotifier.triaged({
        feedback,
        outcome: "rejected",
        actorId: user.id,
      });

      return { ok: true };
    },
  });

  /**
   * Soft-delete a feedback row. Owner-only.
   */
  removeFeedback = $action({
    use: [$ownsProject({ param: "projectId", requires: "feedback:triage" })],
    method: "DELETE",
    path: "/projects/:projectId/feedback/:feedbackId",
    schema: {
      params: z.object({
        projectId: z.integer(),
        feedbackId: z.integer(),
      }),
      response: okSchema,
    },
    handler: async ({ params, user }) => {
      // Triage is Feedback's, an option of Plan. Gated by hand: this controller still checks
      // membership in its handlers, and porting fifty of those is its own
      // quest.
      await this.security.assertCapability(params.projectId, "plan", {
        option: "feedback",
        action: "delete feedback",
      });
      const feedback = await this.loadFeedback(
        params.projectId,
        params.feedbackId,
      );
      await this.feedback.deleteById(feedback.id);
      await this.deleteThread(feedback.id);
      return { ok: true };
    },
  });

  /**
   * Reporter-facing list of the caller's OWN feedback across every project
   * they submitted to (the `/me` profile page). Paginated for `DataTable`,
   * with optional search / status / project filters. No membership needed —
   * feedback belongs to its reporter regardless of project membership.
   */
  listMyFeedback = $action({
    use: [$secure()],
    method: "GET",
    path: "/me/feedback",
    schema: {
      query: pageQuerySchema.extend({
        search: z.string().optional(),
        /**
         * Comma-separated, and an empty or absent value means every status.
         *
         * ⚠️ It used to be an enum carrying `"all"`, a value standing in for
         * the absence of a filter (feedback #2092). A `z.string()` here for
         * the reason `getQuests.status` is one: a list on the wire is one
         * comma-joined param, since `parseQueryString` returns
         * `Record<string, string>` and a repeated key keeps only the last.
         *
         * Unknown entries are DROPPED rather than rejected, so a stale
         * bookmark or a hand-edited link lands on an unfiltered list instead
         * of a 400.
         */
        status: z.string().optional(),
        projectId: z.integer().optional(),
      }),
      response: db.page(myFeedbackResourceSchema),
    },
    handler: async ({ query, user }) => {
      const where = this.feedback.createQueryWhere();
      where.reporterUserId = { eq: user.id };

      if (query.search) {
        where.title = { ilike: `%${query.search}%` };
      }
      const KNOWN = ["pending", "accepted", "rejected"] as const;
      const statuses = [
        ...new Set(
          (query.status ?? "")
            .split(",")
            .map((entry) => entry.trim())
            .filter((entry): entry is (typeof KNOWN)[number] =>
              KNOWN.includes(entry as (typeof KNOWN)[number]),
            ),
        ),
      ];
      // ⚠️ Never `inArray: []`, which throws. An empty selection is the
      // absence of a filter, so the clause is simply not added.
      if (statuses.length > 0) {
        where.status = { inArray: statuses };
      }
      if (query.projectId) {
        where.projectId = { eq: query.projectId };
      }

      query.sort ??= "-createdAt";

      const result = await this.feedbackWith.paginate(
        query,
        { where, include: FeedbackController.withRelationsAndProject },
        { count: true },
      );

      return {
        ...result,
        content: await this.toMyResources(result.content),
      };
    },
  });

  /**
   * The distinct projects the caller has feedback in — drives the project
   * filter dropdown on the `/me` feedback page. A reporter may have
   * submitted feedback to projects they are not a member of, so this can't
   * be derived from the user's own project list.
   */
  listMyFeedbackProjects = $action({
    use: [$secure()],
    method: "GET",
    path: "/me/feedback-projects",
    schema: {
      response: z.object({
        items: z.array(
          z.object({
            id: z.integer(),
            title: z.string(),
            icon: z.union([z.uuid(), z.null()]).optional(),
          }),
        ),
      }),
    },
    handler: async ({ user }) => {
      const rows = await this.feedback.findMany({
        where: { reporterUserId: { eq: user.id } },
        columns: ["projectId"],
      });
      const ids = [...new Set(rows.map((r) => r.projectId))];
      if (ids.length === 0) return { items: [] };

      // Chunked, then sorted here: the reporter's project list is bounded by
      // how many projects they have written feedback in, which nothing caps.
      const camps = (
        await this.bound.collect(ids, (batch) =>
          this.projects.findMany({ where: { id: { inArray: batch } } }),
        )
      ).sort((a, b) => a.title.localeCompare(b.title));
      return {
        items: camps.map((c) => ({
          id: c.id,
          title: c.title,
          icon: c.icon ?? null,
        })),
      };
    },
  });

  /**
   * Edit one of the caller's own feedback items. Allowed only while the
   * feedback is still `pending` — once the owner triages it (accepted →
   * quest, or rejected) it is locked. Reporter-only: a feedback item the
   * caller didn't submit 404s (never 403 — avoids leaking existence).
   */
  updateMyFeedback = $action({
    use: [$secure()],
    method: "POST",
    path: "/me/feedback/:feedbackId",
    schema: {
      params: z.object({ feedbackId: z.integer() }),
      body: z.object({
        title: z.string().min(1).max(200),
        description: z.string().min(1).max(10_000),
        tags: z.array(z.string().max(100)).max(20).optional(),
      }),
      response: myFeedbackResourceSchema,
    },
    handler: async ({ params, body, user }) => {
      const feedback = await this.loadMyFeedback(params.feedbackId, user.id);
      if (feedback.status !== "pending") {
        throw new BadRequestError("Only pending feedback can be edited");
      }

      // A member trusted the text they read, or its reporter (#Q4725). A
      // new text from a reporter the project no longer trusts was read by
      // nobody: the item waits for a member again, or a withdraw would leave
      // the reporter a way to reach an agent through an old item.
      const dropTrust =
        feedback.untrusted &&
        !!feedback.trustedAt &&
        !(await this.trustedReporters.find(feedback.projectId, user.id));

      await this.feedback.updateById(feedback.id, {
        title: body.title.slice(0, 200),
        description: body.description.slice(0, 10_000),
        tags: (body.tags ?? []).slice(0, 20),
        ...(dropTrust ? { trustedAt: null, trustedBy: null } : {}),
      });

      const updated = await this.feedbackWith.findById(feedback.id, {
        include: FeedbackController.withRelationsAndProject,
      });
      const [resource] = await this.toMyResources([
        updated as MyFeedbackWithRelations,
      ]);
      return resource;
    },
  });

  /**
   * Soft-delete one of the caller's OWN feedback. Allowed only while
   * `pending`; reporter-only (404 otherwise).
   */
  deleteMyFeedback = $action({
    use: [$secure()],
    method: "DELETE",
    path: "/me/feedback/:feedbackId",
    schema: {
      params: z.object({ feedbackId: z.integer() }),
      response: okSchema,
    },
    handler: async ({ params, user }) => {
      const feedback = await this.loadMyFeedback(params.feedbackId, user.id);
      if (feedback.status !== "pending") {
        throw new BadRequestError("Only pending feedback can be deleted");
      }
      await this.feedback.deleteById(feedback.id);
      await this.deleteThread(feedback.id);
      return { ok: true };
    },
  });

  /**
   * Load the target project and reject when Support is off.
   * Used by submit + attachment-upload — the only two endpoints
   * non-members can reach, so they need their own opt-in gate.
   *
   * Reads the Support capability, never the old `projects.features.feedback`
   * (dropped with #E74), which every project carried as `true` and so would
   * have opened every public submit endpoint.
   */
  protected async assertFeedbackOpen(projectId: number) {
    const project = await this.projects.findOne({
      where: { id: { eq: projectId } },
    });
    if (!project) {
      throw new NotFoundError("Project not found");
    }
    const capabilities = await this.security.capabilitiesOf(projectId);
    if (!this.security.capabilityOption(capabilities, "plan", "feedback")) {
      throw new ForbiddenError("This project is not accepting feedback");
    }
    return project;
  }

  /**
   * Load a feedback row by id, asserting it belongs to the expected
   * project.
   */
  protected async loadFeedback(
    projectId: number,
    feedbackId: number,
  ): Promise<FeedbackWithRelations> {
    const feedback = await this.feedbackWith.findOne({
      where: {
        id: { eq: feedbackId },
        projectId: { eq: projectId },
      },
      include: FeedbackController.withRelations,
    });
    if (!feedback) {
      throw new NotFoundError("Feedback not found");
    }
    return feedback;
  }

  /**
   * Resolve a per-project feedback `shortId` to its global id.
   *
   * One statement. The MCP tools used to list every feedback in the project
   * and scan the result in memory, which meant a `feedback_shortId` on a
   * quest went through the whole resource mapper - reporter, attachments,
   * linked quests - to read one integer. On D1 that is also how the mapper's
   * attachment lookup took the shortId path down with it when project 1
   * crossed 100 attachment ids.
   *
   * Returns `undefined` when nothing matches, leaving the caller to phrase
   * the refusal: the MCP tools want a `NotFoundError` naming the shortId.
   */
  public async resolveShortId(
    projectId: number,
    shortId: number,
  ): Promise<number | undefined> {
    const found = await this.feedback.findOne({
      where: { projectId: { eq: projectId }, shortId: { eq: shortId } },
    });
    return found?.id;
  }

  /**
   * Resolve reporter, attachment metadata, and linked-quest stubs for a batch
   * of feedback. Single round-trip per related table to avoid N+1.
   */
  protected async toResources(
    rows: FeedbackWithRelations[],
  ): Promise<FeedbackResource[]> {
    if (rows.length === 0) return [];

    // Attachments are a `uuid[]` column, not a foreign key, so this one stays
    // a lookup: there is no relation to declare over a JSON array. The
    // reporter and the linked quests arrived with the row.
    // Chunked: this list grows with the attachments the rows happen to carry,
    // not with the page size, so on D1 it crosses the 100-parameter ceiling on
    // data volume alone. It did, in production, on 2026-09-02.
    const fileIds = [...new Set(rows.flatMap((p) => p.attachments ?? []))];
    const fileEntities = await this.bound.collect(fileIds, (batch) =>
      this.fileRepo.findMany({ where: { id: { inArray: batch } } }),
    );
    const fileById = new Map(fileEntities.map((f) => [f.id, f]));

    return rows.map((p) => {
      const reporter = p.reporter;
      const attachmentUrls = (p.attachments ?? []).flatMap((id) => {
        const f = fileById.get(id);
        if (!f) return [];
        return [
          {
            id: f.id,
            name: f.name,
            url: `/api/files/${f.id}`,
            mimeType: f.mimeType,
            size: f.size,
          },
        ];
      });
      const linked = (p.linkedQuests ?? []).map((q) => ({
        id: q.id,
        shortId: q.shortId,
        title: q.title,
        status: q.completedAt
          ? ("completed" as const)
          : q.acceptedAt
            ? ("in_progress" as const)
            : ("todo" as const),
        priority: q.priority,
        area: q.area,
        acceptedAt: q.acceptedAt ?? undefined,
        completedAt: q.completedAt ?? undefined,
      }));
      return {
        ...p,
        reporter: reporter
          ? {
              id: reporter.id,
              username: reporter.username ?? undefined,
              // Through `displayName` (#Q3886), with no fallback: a reporter
              // without a name is shown by the caller's own fallback.
              name:
                displayName(
                  {
                    firstName: reporter.firstName,
                    lastName: reporter.lastName,
                  },
                  "",
                ) || undefined,
              picture: reporter.picture ?? undefined,
            }
          : undefined,
        attachmentUrls,
        linkedQuests: linked,
        truster: p.truster
          ? {
              id: p.truster.id,
              name:
                displayName(
                  {
                    firstName: p.truster.firstName,
                    lastName: p.truster.lastName,
                  },
                  "",
                ) ||
                p.truster.username ||
                undefined,
            }
          : undefined,
      };
    });
  }

  /**
   * Load a feedback row owned by the caller (its reporter). Returns 404 —
   * not 403 — when the row is missing OR belongs to someone else, so a
   * reporter can never probe for another user's feedback ids.
   */
  protected async loadMyFeedback(
    feedbackId: number,
    userId: string,
  ): Promise<Feedback> {
    const feedback = await this.feedback.findOne({
      where: { id: { eq: feedbackId } },
    });
    if (!feedback || feedback.reporterUserId !== userId) {
      throw new NotFoundError("Feedback not found");
    }
    return feedback;
  }

  /**
   * Like {@link toResources} but joins each feedback row's owning project
   * (title + icon) — for the reporter's cross-project `/me` list.
   */
  protected async toMyResources(
    rows: MyFeedbackWithRelations[],
  ): Promise<MyFeedbackResource[]> {
    if (rows.length === 0) return [];

    // `toResources` maps positionally, so index i still names row i.
    const base = await this.toResources(rows);

    return base.map((resource, i) => {
      const c = rows[i]?.project;
      return {
        ...resource,
        project: c
          ? { id: c.id, title: c.title, icon: c.icon ?? null }
          : { id: resource.projectId, title: "—", icon: null },
      };
    });
  }

  /**
   * An item's thread goes with it, by hand (#E185): its comments are rows of
   * core's table, and nothing cascades from a feedback item any more. After
   * the row, so a refused delete never leaves an item without its thread.
   */
  protected async deleteThread(feedbackId: number): Promise<void> {
    await this.commentService.deleteForSubjects(PlanCommentSubjects.FEEDBACK, [
      feedbackId,
    ]);
  }

  /**
   * Whether a comment on this feedback item carries the file. Reads the
   * thread's `attachments` columns only: a thread is capped by use, not by
   * schema, but its rows are small, and this runs on a member's explicit
   * fetch of one file.
   */
  protected async commentCarries(
    feedbackId: number,
    attachmentId: string,
  ): Promise<boolean> {
    const rows = await this.comments.findMany({
      where: {
        subjectType: { eq: PlanCommentSubjects.FEEDBACK },
        subjectId: { eq: feedbackId },
      },
      columns: ["attachments"],
    });
    return rows.some((row) => (row.attachments ?? []).includes(attachmentId));
  }

  /**
   * Verify every claimed attachment was uploaded by the same user. Prevents a
   * caller from referencing another user's files in their feedback.
   */
  protected async assertAttachmentsBelongToUser(
    ids: string[],
    userId: string,
  ): Promise<void> {
    const found = await this.bound.collect(ids, (batch) =>
      this.fileRepo.findMany({
        where: {
          id: { inArray: batch },
          creator: { eq: userId },
          bucket: { eq: FeedbackRateLimiter.ATTACHMENT_BUCKET },
        },
      }),
    );
    if (found.length !== ids.length) {
      throw new HttpError(
        { status: 400 },
        { message: "One or more attachments are invalid" },
      );
    }
  }

  protected extractExtension(name: string): string | undefined {
    const idx = name.lastIndexOf(".");
    if (idx < 0 || idx === name.length - 1) return undefined;
    return name.slice(idx + 1).toLowerCase();
  }
}
