import { sigilScrubUrl } from "@alepha/lore/sigil";
import {
  CommentService,
  ProjectMembershipService,
  ProjectSecurityService,
  auditActor,
  auditScope,
} from "@lore/core/api";
import {
  comments,
  displayName,
  type Project,
  projects,
  type User,
  users,
} from "@lore/core/schemas";
import { $inject, type Infer } from "alepha";
import { files, mimeEssence } from "alepha/api/files";
import {
  InvitationService,
  organizationInvitations,
} from "alepha/api/organizations";
import { DateTimeProvider } from "alepha/datetime";
import { $repository, $sequence, type PageQuery } from "alepha/orm";
import type { UserAccountToken } from "alepha/security";
import {
  BadRequestError,
  ConflictError,
  ForbiddenError,
  NotFoundError,
} from "alepha/server";
import { FileSystemProvider } from "alepha/system";

import { type Feedback, feedback } from "../entities/feedback.ts";
import type { Quest } from "../entities/quests.ts";
import { workRelations } from "../relations/workRelations.ts";
import type { feedbackBodySchema } from "../schemas/feedbackBodySchema.ts";
import type { FeedbackResource } from "../schemas/feedbackResourceSchema.ts";
import type { FeedbackSource } from "../schemas/feedbackSourceSchema.ts";
import { newestFeedbackTrail } from "../schemas/feedbackTrailSchema.ts";
import type { MyFeedbackResource } from "../schemas/myFeedbackResourceSchema.ts";
import type { TrustedReporterResource } from "../schemas/trustedReporterResourceSchema.ts";
import { FeedbackRateLimiter } from "./FeedbackRateLimiter.ts";
import { FeedbackTrustedReporters } from "./FeedbackTrustedReporters.ts";
import { PlanAudits } from "./PlanAudits.ts";
import { PlanCommentSubjects } from "./PlanCommentSubjects.ts";
import { WorkBuckets } from "./WorkBuckets.ts";
import { WorkEventSources } from "./WorkEventSources.ts";

/**
 * A feedback row carrying the relations a resource needs, as `include`
 * returns them.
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
 * Feedback submission, inbox reads, trust management, and triage operations
 * extracted from `FeedbackController` (#E230, #Q5468).
 */
export class FeedbackTriageService {
  /**
   * What every feedback read needs alongside the row itself.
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
    ...FeedbackTriageService.withRelations,
    project: true,
  } as const;

  protected readonly eventSources = $inject(WorkEventSources);
  protected readonly feedback = $repository(feedback);
  protected readonly feedbackWith = $repository(workRelations, "feedback");
  protected readonly projects = $repository(projects);
  protected readonly users = $repository(users);
  protected readonly fileRepo = $repository(files);
  protected readonly comments = $repository(comments);
  protected readonly commentService = $inject(CommentService);
  protected readonly membership = $inject(ProjectMembershipService);
  protected readonly rateLimiter = $inject(FeedbackRateLimiter);
  protected readonly audits = $inject(PlanAudits);
  protected readonly dateTime = $inject(DateTimeProvider);
  protected readonly security = $inject(ProjectSecurityService);
  protected readonly fileSystem = $inject(FileSystemProvider);
  protected readonly trustedReporters = $inject(FeedbackTrustedReporters);
  protected readonly buckets = $inject(WorkBuckets);
  protected readonly invitationService = $inject(InvitationService);
  protected readonly organizationInvitations = $repository(
    organizationInvitations,
  );

  /**
   * Per-project sequence for `feedback.shortId`.
   *
   * ⚠️ `$sequence` keys its counter on this property name (`feedbackShortId`):
   * never rename without migrating `alepha_sequences`.
   */
  protected feedbackShortId = $sequence();

  /**
   * Submit feedback for a project.
   */
  public async submit(
    projectId: number,
    body: Infer<typeof feedbackBodySchema>,
    user: UserAccountToken,
  ): Promise<{ id: number; shortId: number }> {
    await this.assertFeedbackOpen(projectId);

    const insider = await this.security.holds(
      projectId,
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

    const trustedReporter = insider
      ? undefined
      : await this.trustedReporters.find(projectId, user.id);

    const shortId = await this.feedbackShortId.next(String(projectId));

    const created = await this.eventSources.submit({
      projectId,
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
      ...auditActor(user),
      ...auditScope(projectId),
      resourceType: "feedback",
      resourceId: String(created.shortId),
      description: created.title,
      metadata: { id: created.id },
    });

    return { id: created.id, shortId: created.shortId };
  }

  /**
   * The projects the caller belongs to that accept feedback.
   */
  public async listTargets(
    userId: string,
  ): Promise<Array<{ id: number; slug: string; title: string }>> {
    // Each project comes with its enabled capabilities, read for the whole
    // list in one query: asking `capabilitiesOf` again was one per project
    // (#Q6489).
    const mine = await this.membership.listProjectsOf(userId, (all) =>
      all.filter((it) => !it.archivedAt),
    );
    return mine
      .filter((it) =>
        it.capabilities.some(
          (row) => row.key === "plan" && row.options.feedback === true,
        ),
      )
      .map((it) => ({ id: it.id, slug: it.slug, title: it.title }));
  }

  /**
   * Minimal public project info for the feedback request page, addressed by slug.
   */
  public async feedbackContext(slug: string) {
    const found = await this.projects.findOne({
      where: { slug: { eq: slug } },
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
  }

  /**
   * Upload a single attachment for a future feedback item.
   */
  public async uploadAttachment(
    projectId: number,
    file: File,
    user: UserAccountToken,
  ) {
    await this.assertFeedbackOpen(projectId);
    if (!(await this.security.holds(projectId, user.id, "feedback:read"))) {
      await this.rateLimiter.assertAttachmentAllowed(user.id);
    }

    const limits = this.rateLimiter.options();

    if (file.size > limits.maxFileSizeBytes) {
      throw new BadRequestError(
        `File too large (max ${Math.round(limits.maxFileSizeBytes / 1024 / 1024)} MB)`,
      );
    }

    // A client may add a charset to a text type, as Bun's `fetch` does.
    if (!limits.allowedMimeTypes.includes(mimeEssence(file.type))) {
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

    const stored = await this.buckets.feedbackAttachments.upload(reusable, {
      user,
    });

    return {
      id: stored.id,
      name: stored.name,
      size: stored.size,
      mimeType: stored.mimeType,
    };
  }

  /**
   * List feedback for a project, filtered by status.
   */
  public async listFeedback(
    projectId: number,
    query: {
      status?: "pending" | "accepted" | "rejected" | "all";
      limit?: number;
      offset?: number;
    },
  ): Promise<{ items: FeedbackResource[]; hasMore: boolean }> {
    const status = query.status ?? "pending";
    const limit = query.limit ?? 10;
    const offset = query.offset ?? 0;
    const where = this.feedback.createQueryWhere();
    where.projectId = { eq: projectId };
    if (status !== "all") {
      where.status = { eq: status };
    }

    const rows = await this.feedbackWith.findMany({
      where,
      orderBy: [{ column: "createdAt", direction: "desc" }],
      include: FeedbackTriageService.withRelations,
      limit: limit + 1,
      offset,
    });

    const hasMore = rows.length > limit;

    return {
      items: await this.toResources(hasMore ? rows.slice(0, limit) : rows, {
        reporterTrust: true,
      }),
      hasMore,
    };
  }

  /**
   * Count feedback rows in one state and how many pending outside items wait
   * for trust.
   */
  public async countFeedback(
    projectId: number,
    status: "pending" | "accepted" | "rejected" | "all" = "pending",
  ): Promise<{ count: number; awaitingTrust: number }> {
    const where = this.feedback.createQueryWhere();
    where.projectId = { eq: projectId };
    if (status !== "all") {
      where.status = { eq: status };
    }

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
  }

  /**
   * Fetch a single feedback by id, scoped to its project.
   */
  public async getFeedback(
    projectId: number,
    feedbackId: number,
  ): Promise<FeedbackResource> {
    const item = await this.loadFeedback(projectId, feedbackId);
    const [resource] = await this.toResources([item], {
      reporterTrust: true,
    });
    return resource;
  }

  /**
   * Fetch a single feedback item by per-project shortId.
   */
  public async getFeedbackByShortId(
    projectId: number,
    shortId: number,
  ): Promise<FeedbackResource> {
    const row = await this.feedbackWith.findOne({
      where: {
        shortId: { eq: shortId },
        projectId: { eq: projectId },
      },
      include: FeedbackTriageService.withRelations,
    });
    if (!row) {
      throw new NotFoundError("Feedback not found");
    }
    const [resource] = await this.toResources([row], {
      reporterTrust: true,
    });
    return resource;
  }

  /**
   * Every feedback item of the project as `{ shortId, title, status }`.
   */
  public async listFeedbackRefs(projectId: number) {
    const rows = await this.feedback.findMany({
      where: { projectId: { eq: projectId } },
      columns: ["shortId", "title", "status"],
      orderBy: [{ column: "shortId", direction: "desc" }],
    });
    return rows.map((r) => ({
      shortId: r.shortId,
      title: r.title,
      status: r.status,
    }));
  }

  /**
   * Read a single feedback attachment's base64 bytes plus metadata.
   */
  public async getFeedbackAttachment(
    projectId: number,
    feedbackId: number,
    attachmentId: string,
  ) {
    const item = await this.loadFeedback(projectId, feedbackId);

    if (
      !(item.attachments ?? []).includes(attachmentId) &&
      !(await this.commentCarries(item.id, attachmentId))
    ) {
      throw new NotFoundError("Attachment not found on this feedback");
    }

    const file = await this.fileRepo.findOne({
      where: { id: { eq: attachmentId } },
    });
    if (!file) {
      throw new NotFoundError("Attachment file missing");
    }

    const blob = await this.buckets.feedbackAttachments.download(file);
    const data = Buffer.from(await blob.arrayBuffer()).toString("base64");

    return {
      id: file.id,
      name: file.name,
      mimeType: file.mimeType,
      size: file.size,
      data,
    };
  }

  /**
   * Trust an untrusted, pending item.
   */
  public async trustFeedback(
    projectId: number,
    feedbackId: number,
    user: UserAccountToken,
  ): Promise<{ trustedAt: string; trustedBy?: string }> {
    await this.security.assertCapability(projectId, "plan", {
      option: "feedback",
      action: "trust feedback",
    });
    const item = await this.loadFeedback(projectId, feedbackId);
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
    try {
      await this.eventSources.trustFeedback(item, user.id, trustedAt);
    } catch (error) {
      if (!(error instanceof ConflictError)) throw error;
      const won = await this.loadFeedback(projectId, feedbackId);
      return {
        trustedAt: won.trustedAt ?? trustedAt,
        trustedBy: won.trustedBy ?? undefined,
      };
    }
    await this.audits.feedback.logSuccess("trust", {
      ...auditActor(user),
      ...auditScope(projectId),
      resourceType: "feedback",
      resourceId: String(item.shortId),
      description: item.title,
      metadata: { id: item.id },
    });
    return { trustedAt, trustedBy: user.id };
  }

  /**
   * Trust the reporter of an untrusted item and all their pending untrusted
   * items in this project.
   */
  public async trustReporter(
    projectId: number,
    feedbackId: number,
    user: UserAccountToken,
  ): Promise<{ userId: string; trustedItems: number }> {
    await this.security.assertCapability(projectId, "plan", {
      option: "feedback",
      action: "trust a reporter",
    });
    const item = await this.loadFeedback(projectId, feedbackId);
    if (!item.untrusted || !item.reporterUserId) {
      throw new BadRequestError(
        `Feedback ${item.shortId} was written by the team: its reporter needs no trust`,
      );
    }
    const reporterId = item.reporterUserId;
    const { created } = await this.trustedReporters.trust(
      projectId,
      reporterId,
      user.id,
    );

    const pending = await this.feedback.findMany({
      where: {
        projectId: { eq: projectId },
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
          if (!(error instanceof ConflictError)) throw error;
        }
      }
    } finally {
      if (created || trusted.length > 0) {
        await this.audits.feedback.logSuccess("trust-reporter", {
          ...auditActor(user),
          ...auditScope(projectId),
          resourceType: "feedback",
          resourceId: String(item.shortId),
          description: item.title,
          metadata: { userId: reporterId, trusted },
        });
      }
    }
    return { userId: reporterId, trustedItems: trusted.length };
  }

  /**
   * Invite the reporter of a feedback item to join the project (#Q5567).
   * Resolves the reporter's email server-side from `reporterUserId` and
   * delegates to `InvitationService.create` without exposing the email address
   * to the client. Keeps feedback trust separate until the reporter accepts.
   */
  public async inviteReporter(
    projectId: number,
    feedbackId: number,
    user: UserAccountToken,
    options: { rank?: string } = {},
  ): Promise<{ invitationId: string; userId: string }> {
    await this.security.assertCapability(projectId, "plan", {
      option: "feedback",
      action: "invite a reporter",
    });
    const item = await this.loadFeedback(projectId, feedbackId);
    if (!item.reporterUserId) {
      throw new BadRequestError("This feedback item has no reporter to invite");
    }
    const email = item.reporter?.email?.trim();
    if (!email) {
      throw new BadRequestError("This reporter has no email address to invite");
    }
    if (await this.security.isMemberById(projectId, item.reporterUserId)) {
      throw new BadRequestError(
        "This reporter is already a member of this project",
      );
    }
    const organizationId = await this.security.organizationIdOf(projectId);
    const invitation = await this.invitationService.create(
      organizationId,
      {
        email,
        ...(options.rank ? { rank: options.rank } : {}),
      },
      this.security.asProjectCaller(user),
    );
    await this.audits.feedback.logSuccess("invite-reporter", {
      ...auditActor(user),
      ...auditScope(projectId),
      resourceType: "feedback",
      resourceId: String(item.shortId),
      description: item.title,
      metadata: {
        userId: item.reporterUserId,
        invitationId: invitation.id,
        ...(options.rank ? { rank: options.rank } : {}),
      },
    });
    return { invitationId: invitation.id, userId: item.reporterUserId };
  }

  /**
   * List a project's trusted reporters.
   */
  public async listTrustedReporters(
    projectId: number,
  ): Promise<TrustedReporterResource[]> {
    await this.security.assertCapability(projectId, "plan", {
      option: "feedback",
      action: "list trusted reporters",
    });
    const rows = await this.trustedReporters.list(projectId);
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
  }

  /**
   * Withdraw a reporter's trust.
   */
  public async untrustReporter(
    projectId: number,
    userId: string,
    user: UserAccountToken,
  ): Promise<void> {
    await this.security.assertCapability(projectId, "plan", {
      option: "feedback",
      action: "withdraw a reporter's trust",
    });
    const removed = await this.trustedReporters.untrust(projectId, userId);
    if (!removed) {
      throw new NotFoundError("This reporter is not trusted in the project");
    }
    await this.audits.feedback.logSuccess("untrust-reporter", {
      ...auditActor(user),
      ...auditScope(projectId),
      resourceType: "user",
      resourceId: userId,
      metadata: { userId },
    });
  }

  /**
   * Accept a pending feedback item.
   */
  public async acceptFeedback(
    projectId: number,
    feedbackId: number,
    user: UserAccountToken,
  ): Promise<void> {
    await this.security.assertCapability(projectId, "plan", {
      option: "feedback",
      action: "accept feedback",
    });
    const item = await this.loadFeedback(projectId, feedbackId);

    if (item.status !== "pending") {
      throw new BadRequestError("Feedback already triaged");
    }

    await this.feedback.updateById(item.id, {
      status: "accepted",
      triagedAt: this.dateTime.nowISOString(),
      triagedBy: user.id,
    });

    await this.audits.feedback.logSuccess("accept", {
      ...auditActor(user),
      ...auditScope(projectId),
      resourceType: "feedback",
      resourceId: String(item.shortId),
      description: item.title,
      metadata: { id: item.id },
    });
  }

  /**
   * Reject a pending feedback item.
   */
  public async rejectFeedback(
    projectId: number,
    feedbackId: number,
    user: UserAccountToken,
  ): Promise<void> {
    await this.security.assertCapability(projectId, "plan", {
      option: "feedback",
      action: "reject feedback",
    });
    const item = await this.loadFeedback(projectId, feedbackId);

    if (item.status !== "pending") {
      throw new BadRequestError("Feedback already triaged");
    }

    await this.feedback.updateById(item.id, {
      status: "rejected",
      triagedAt: this.dateTime.nowISOString(),
      triagedBy: user.id,
    });

    await this.audits.feedback.logSuccess("reject", {
      ...auditActor(user),
      ...auditScope(projectId),
      resourceType: "feedback",
      resourceId: String(item.shortId),
      description: item.title,
      metadata: { id: item.id },
    });
  }

  /**
   * Soft-delete a feedback row and its thread.
   */
  public async removeFeedback(
    projectId: number,
    feedbackId: number,
  ): Promise<void> {
    await this.security.assertCapability(projectId, "plan", {
      option: "feedback",
      action: "delete feedback",
    });
    const item = await this.loadFeedback(projectId, feedbackId);
    await this.feedback.deleteById(item.id);
    await this.deleteThread(item.id);
  }

  /**
   * Reporter-facing list of the caller's own feedback across projects.
   */
  public async listMyFeedback(
    query: PageQuery & {
      search?: string;
      status?: string;
      projectId?: number;
    },
    userId: string,
  ) {
    const where = this.feedback.createQueryWhere();
    where.reporterUserId = { eq: userId };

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
    if (statuses.length > 0) {
      where.status = { inArray: statuses };
    }
    if (query.projectId) {
      where.projectId = { eq: query.projectId };
    }

    query.sort ??= "-createdAt";

    const result = await this.feedbackWith.paginate(
      query,
      { where, include: FeedbackTriageService.withRelationsAndProject },
      { count: true },
    );

    return {
      ...result,
      content: await this.toMyResources(result.content),
    };
  }

  /**
   * Distinct projects the caller has feedback in.
   */
  public async listMyFeedbackProjects(userId: string) {
    const rows = await this.feedback.findMany({
      where: { reporterUserId: { eq: userId } },
      columns: ["projectId"],
    });
    const ids = [...new Set(rows.map((r) => r.projectId))];
    if (ids.length === 0) return { items: [] };

    const camps = (
      await this.projects.findMany({ where: { id: { inArray: ids } } })
    ).sort((a, b) => a.title.localeCompare(b.title));
    return {
      items: camps.map((c) => ({
        id: c.id,
        title: c.title,
        icon: c.icon ?? null,
      })),
    };
  }

  /**
   * Edit one of the caller's own pending feedback items.
   */
  public async updateMyFeedback(
    feedbackId: number,
    body: { title: string; description: string; tags?: string[] },
    userId: string,
  ): Promise<MyFeedbackResource> {
    const item = await this.loadMyFeedback(feedbackId, userId);
    if (item.status !== "pending") {
      throw new BadRequestError("Only pending feedback can be edited");
    }

    const dropTrust =
      item.untrusted &&
      !!item.trustedAt &&
      !(await this.trustedReporters.find(item.projectId, userId));

    await this.feedback.updateById(item.id, {
      title: body.title.slice(0, 200),
      description: body.description.slice(0, 10_000),
      tags: (body.tags ?? []).slice(0, 20),
      ...(dropTrust ? { trustedAt: null, trustedBy: null } : {}),
    });

    const updated = await this.feedbackWith.findById(item.id, {
      include: FeedbackTriageService.withRelationsAndProject,
    });
    const [resource] = await this.toMyResources([
      updated as MyFeedbackWithRelations,
    ]);
    return resource;
  }

  /**
   * Soft-delete one of the caller's own pending feedback items.
   */
  public async deleteMyFeedback(
    feedbackId: number,
    userId: string,
  ): Promise<void> {
    const item = await this.loadMyFeedback(feedbackId, userId);
    if (item.status !== "pending") {
      throw new BadRequestError("Only pending feedback can be deleted");
    }
    await this.feedback.deleteById(item.id);
    await this.deleteThread(item.id);
  }

  /**
   * Resolve a per-project feedback `shortId` to its global id.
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

  protected scrubSource(
    source: FeedbackSource | undefined,
  ): FeedbackSource | undefined {
    if (!source) return source;
    return {
      ...source,
      hostUrl: sigilScrubUrl(source.hostUrl),
      hostPath: sigilScrubUrl(source.hostPath),
      ...(source.trail ? { trail: newestFeedbackTrail(source.trail) } : {}),
    };
  }

  protected nameOf(user: User): string | undefined {
    return (
      displayName({ firstName: user.firstName, lastName: user.lastName }, "") ||
      undefined
    );
  }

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

  protected async loadFeedback(
    projectId: number,
    feedbackId: number,
  ): Promise<FeedbackWithRelations> {
    const item = await this.feedbackWith.findOne({
      where: {
        id: { eq: feedbackId },
        projectId: { eq: projectId },
      },
      include: FeedbackTriageService.withRelations,
    });
    if (!item) {
      throw new NotFoundError("Feedback not found");
    }
    return item;
  }

  protected async toResources(
    rows: FeedbackWithRelations[],
    options: { reporterTrust?: boolean } = {},
  ): Promise<FeedbackResource[]> {
    if (rows.length === 0) return [];

    const [trustedReporters, reporterMemberships] = options.reporterTrust
      ? await Promise.all([
          this.trustedReporters.trustedAmong(
            rows.flatMap((row) =>
              row.untrusted && row.reporterUserId
                ? [{ projectId: row.projectId, userId: row.reporterUserId }]
                : [],
            ),
          ),
          this.reporterMembershipsOf(rows),
        ])
      : [undefined, undefined];

    const fileIds = [...new Set(rows.flatMap((p) => p.attachments ?? []))];
    const fileEntities = fileIds.length
      ? await this.fileRepo.findMany({ where: { id: { inArray: fileIds } } })
      : [];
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
        ...(trustedReporters && p.untrusted && p.reporterUserId
          ? {
              reporterTrusted: trustedReporters.has(
                `${p.projectId}:${p.reporterUserId}`,
              ),
            }
          : {}),
        ...(reporterMemberships && p.reporterUserId
          ? (() => {
              const membership = reporterMemberships.get(
                `${p.projectId}:${p.reporterUserId}`,
              );
              return membership ? { reporterMembership: membership } : {};
            })()
          : {}),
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

  protected async loadMyFeedback(
    feedbackId: number,
    userId: string,
  ): Promise<Feedback> {
    const item = await this.feedback.findOne({
      where: { id: { eq: feedbackId } },
    });
    if (!item || item.reporterUserId !== userId) {
      throw new NotFoundError("Feedback not found");
    }
    return item;
  }

  protected async toMyResources(
    rows: MyFeedbackWithRelations[],
  ): Promise<MyFeedbackResource[]> {
    if (rows.length === 0) return [];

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

  protected async deleteThread(feedbackId: number): Promise<void> {
    await this.commentService.deleteForSubjects(PlanCommentSubjects.FEEDBACK, [
      feedbackId,
    ]);
  }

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

  protected async assertAttachmentsBelongToUser(
    ids: string[],
    userId: string,
  ): Promise<void> {
    if (ids.length === 0) return;
    const found = await this.fileRepo.findMany({
      where: {
        id: { inArray: ids },
        creator: { eq: userId },
        bucket: { eq: FeedbackRateLimiter.ATTACHMENT_BUCKET },
      },
    });
    if (found.length !== ids.length) {
      throw new BadRequestError("One or more attachments are invalid");
    }
  }

  protected extractExtension(name: string): string | undefined {
    const idx = name.lastIndexOf(".");
    if (idx < 0 || idx === name.length - 1) return undefined;
    return name.slice(idx + 1).toLowerCase();
  }

  /**
   * Batch-compute each reporter's project membership / pending invitation
   * state for member-facing feedback reads (#Q5567).
   */
  protected async reporterMembershipsOf(
    rows: FeedbackWithRelations[],
  ): Promise<Map<string, "none" | "invited" | "member">> {
    const result = new Map<string, "none" | "invited" | "member">();
    const withReporter = rows.filter((row) => !!row.reporterUserId);
    if (withReporter.length === 0) return result;

    const projectIds = [...new Set(withReporter.map((row) => row.projectId))];
    const orgByProject =
      await this.security.organizationIdsByProject(projectIds);
    const orgIds = [...new Set(orgByProject.values())];
    if (orgIds.length === 0) return result;

    const userIds = [
      ...new Set(
        withReporter
          .map((row) => row.reporterUserId)
          .filter((id): id is string => !!id),
      ),
    ];
    const emails = [
      ...new Set(
        withReporter
          .map((row) => row.reporter?.email?.trim().toLowerCase())
          .filter((email): email is string => !!email),
      ),
    ];

    const [memberRows, invitationRows] = await Promise.all([
      this.security.members.findMany({
        where: {
          organizationId: { inArray: orgIds },
          userId: { inArray: userIds },
        },
        columns: ["organizationId", "userId"],
      }),
      emails.length > 0
        ? this.organizationInvitations.findMany({
            where: {
              organizationId: { inArray: orgIds },
              email: { inArray: emails },
              status: { eq: "pending" },
            },
            columns: ["organizationId", "email"],
          })
        : Promise.resolve([]),
    ]);

    const memberKeys = new Set(
      memberRows.map((row) => `${row.organizationId}:${row.userId}`),
    );
    const invitedKeys = new Set(
      invitationRows.map(
        (row) => `${row.organizationId}:${row.email.trim().toLowerCase()}`,
      ),
    );

    for (const row of withReporter) {
      const orgId = orgByProject.get(row.projectId);
      if (!orgId || !row.reporterUserId) continue;
      const key = `${row.projectId}:${row.reporterUserId}`;
      if (memberKeys.has(`${orgId}:${row.reporterUserId}`)) {
        result.set(key, "member");
      } else {
        const email = row.reporter?.email?.trim().toLowerCase();
        if (email && invitedKeys.has(`${orgId}:${email}`)) {
          result.set(key, "invited");
        } else if (email) {
          result.set(key, "none");
        }
      }
    }

    return result;
  }
}
