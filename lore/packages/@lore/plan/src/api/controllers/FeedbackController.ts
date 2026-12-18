import { $ownsProject } from "@lore/core/api";
import { $inject, z } from "alepha";
import { db, pageQuerySchema } from "alepha/orm";
import { $secure } from "alepha/security";
import { $action, okSchema } from "alepha/server";

import { feedback } from "../entities/feedback.ts";
import { feedbackBodySchema } from "../schemas/feedbackBodySchema.ts";
import { feedbackResourceSchema } from "../schemas/feedbackResourceSchema.ts";
import { myFeedbackResourceSchema } from "../schemas/myFeedbackResourceSchema.ts";
import { trustedReporterResourceSchema } from "../schemas/trustedReporterResourceSchema.ts";
import { FeedbackTriageService } from "../services/FeedbackTriageService.ts";
import { WorkBuckets } from "../services/WorkBuckets.ts";

/**
 * Feedback endpoints. All endpoints require authentication — there is no
 * anonymous / embed-token path.
 */
export class FeedbackController {
  protected readonly triage = $inject(FeedbackTriageService);
  protected readonly buckets = $inject(WorkBuckets);

  public get attachmentBucket() {
    return this.buckets.feedbackAttachments;
  }

  submitFeedback = $action({
    use: [$secure()],
    method: "POST",
    path: "/projects/:projectId/feedback",
    schema: {
      params: z.object({ projectId: z.integer() }),
      body: feedbackBodySchema,
      response: z.object({ id: z.integer(), shortId: z.integer() }),
    },
    handler: async ({ params, body, user }) =>
      this.triage.submit(params.projectId, body, user),
  });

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
    handler: async ({ user }) => this.triage.listTargets(user.id),
  });

  feedbackContext = $action({
    use: [$secure()],
    method: "GET",
    path: "/projects/by-slug/:slug/feedback/context",
    schema: {
      params: z.object({ slug: z.string() }),
      response: z.object({
        projectId: z.integer(),
        title: z.string(),
        icon: z.union([z.uuid(), z.null()]).optional(),
        maxAttachments: z.integer(),
        maxFileSizeMb: z.integer(),
      }),
    },
    handler: async ({ params }) => this.triage.feedbackContext(params.slug),
  });

  uploadFeedbackAttachment = $action({
    use: [$secure()],
    method: "POST",
    path: "/projects/:projectId/feedback/attachments",
    schema: {
      params: z.object({ projectId: z.integer() }),
      body: z.object({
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
    handler: async ({ params, body, user }) =>
      this.triage.uploadAttachment(params.projectId, body.file, user),
  });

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
        limit: z.integer().min(1).max(50).optional(),
        offset: z.integer().min(0).optional(),
      }),
      response: z.object({
        items: z.array(feedbackResourceSchema),
        hasMore: z.boolean(),
      }),
    },
    handler: async ({ params, query }) =>
      this.triage.listFeedback(params.projectId, query),
  });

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
        awaitingTrust: z.integer(),
      }),
    },
    handler: async ({ params, query }) =>
      this.triage.countFeedback(params.projectId, query.status),
  });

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
    handler: async ({ params }) =>
      this.triage.getFeedback(params.projectId, params.feedbackId),
  });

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
    handler: async ({ params }) =>
      this.triage.getFeedbackByShortId(params.projectId, params.shortId),
  });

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
    handler: async ({ params }) =>
      this.triage.listFeedbackRefs(params.projectId),
  });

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
    handler: async ({ params }) =>
      this.triage.getFeedbackAttachment(
        params.projectId,
        params.feedbackId,
        params.attachmentId,
      ),
  });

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
    handler: async ({ params, user }) =>
      this.triage.trustFeedback(params.projectId, params.feedbackId, user),
  });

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
        trustedItems: z.integer(),
      }),
    },
    handler: async ({ params, user }) =>
      this.triage.trustReporter(params.projectId, params.feedbackId, user),
  });

  inviteReporter = $action({
    use: [
      $ownsProject({
        param: "projectId",
        requires: ["feedback:read", "invitation:create"],
        secure: { sessionOnly: true },
      }),
    ],
    method: "POST",
    path: "/projects/:projectId/feedback/:feedbackId/invite-reporter",
    schema: {
      params: z.object({
        projectId: z.integer(),
        feedbackId: z.integer(),
      }),
      body: z.object({
        rank: z.text().optional(),
      }),
      response: z.object({
        invitationId: z.uuid(),
        userId: z.uuid(),
      }),
    },
    handler: async ({ params, body, user }) =>
      this.triage.inviteReporter(
        params.projectId,
        params.feedbackId,
        user,
        body,
      ),
  });

  listTrustedReporters = $action({
    use: [$ownsProject({ param: "projectId", requires: "feedback:triage" })],
    method: "GET",
    path: "/projects/:projectId/feedback/trusted-reporters",
    schema: {
      params: z.object({ projectId: z.integer() }),
      response: z.array(trustedReporterResourceSchema),
    },
    handler: async ({ params }) =>
      this.triage.listTrustedReporters(params.projectId),
  });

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
      await this.triage.untrustReporter(params.projectId, params.userId, user);
      return { ok: true };
    },
  });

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
      await this.triage.acceptFeedback(
        params.projectId,
        params.feedbackId,
        user,
      );
      return { ok: true };
    },
  });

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
      await this.triage.rejectFeedback(
        params.projectId,
        params.feedbackId,
        user,
      );
      return { ok: true };
    },
  });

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
    handler: async ({ params }) => {
      await this.triage.removeFeedback(params.projectId, params.feedbackId);
      return { ok: true };
    },
  });

  listMyFeedback = $action({
    use: [$secure()],
    method: "GET",
    path: "/me/feedback",
    schema: {
      query: pageQuerySchema.extend({
        search: z.string().optional(),
        status: z.string().optional(),
        projectId: z.integer().optional(),
      }),
      response: db.page(myFeedbackResourceSchema),
    },
    handler: async ({ query, user }) =>
      this.triage.listMyFeedback(query, user.id),
  });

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
    handler: async ({ user }) => this.triage.listMyFeedbackProjects(user.id),
  });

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
    handler: async ({ params, body, user }) =>
      this.triage.updateMyFeedback(params.feedbackId, body, user.id),
  });

  deleteMyFeedback = $action({
    use: [$secure()],
    method: "DELETE",
    path: "/me/feedback/:feedbackId",
    schema: {
      params: z.object({ feedbackId: z.integer() }),
      response: okSchema,
    },
    handler: async ({ params, user }) => {
      await this.triage.deleteMyFeedback(params.feedbackId, user.id);
      return { ok: true };
    },
  });

  /**
   * Resolve a per-project feedback `shortId` to its global id.
   */
  public async resolveShortId(
    projectId: number,
    shortId: number,
  ): Promise<number | undefined> {
    return this.triage.resolveShortId(projectId, shortId);
  }
}
