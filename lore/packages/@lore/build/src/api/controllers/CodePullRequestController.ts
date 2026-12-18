import { $ownsProject } from "@lore/core/api";
import { $inject, z } from "alepha";
import { $action } from "alepha/server";

import { codeCommitStatusSchema } from "../schemas/codeCommitStatusSchema.ts";
import { codeCommitStatusSetSchema } from "../schemas/codeCommitStatusSetSchema.ts";
import { codePullRequestCommentCreateSchema } from "../schemas/codePullRequestCommentCreateSchema.ts";
import { codePullRequestCommentSchema } from "../schemas/codePullRequestCommentSchema.ts";
import { codePullRequestCreateSchema } from "../schemas/codePullRequestCreateSchema.ts";
import { codePullRequestDetailSchema } from "../schemas/codePullRequestDetailSchema.ts";
import { codePullRequestMergeResultSchema } from "../schemas/codePullRequestMergeResultSchema.ts";
import { codePullRequestMergeSchema } from "../schemas/codePullRequestMergeSchema.ts";
import { codePullRequestReviewCreateSchema } from "../schemas/codePullRequestReviewCreateSchema.ts";
import { codePullRequestReviewSchema } from "../schemas/codePullRequestReviewSchema.ts";
import { CODE_PULL_REQUEST_STATES } from "../schemas/codePullRequestStateSchema.ts";
import { codePullRequestSummarySchema } from "../schemas/codePullRequestSummarySchema.ts";
import { codePullRequestUpdateSchema } from "../schemas/codePullRequestUpdateSchema.ts";
import { gitRepositorySlugSchema } from "../schemas/gitRepositorySlugSchema.ts";
import { CodePullRequestService } from "../services/CodePullRequestService.ts";
import { CodeReadAccess } from "../services/CodeReadAccess.ts";
import { GitRepositoryService } from "../services/GitRepositoryService.ts";

/**
 * Pure REST controller for native Lore pull requests, comments, reviews, and
 * commit statuses (#Q5442, #E225).
 *
 * Reads gate on `code:read`; all mutations including merge and commit statuses
 * gate on `code:write` (Member default).
 */
export class CodePullRequestController {
  protected readonly access = $inject(CodeReadAccess);
  protected readonly pullRequests = $inject(CodePullRequestService);
  protected readonly repositories = $inject(GitRepositoryService);

  protected readonly repoParams = z.object({
    projectId: z.integer(),
    slug: gitRepositorySlugSchema,
  });

  protected readonly prParams = this.repoParams.extend({
    number: z.integer().min(1),
  });

  protected readGate = () =>
    $ownsProject({ param: "projectId", requires: "code:read" });

  protected writeGate = (action: string) =>
    $ownsProject({
      param: "projectId",
      requires: "code:write",
      capability: { key: "build", action },
    });

  listCodePullRequests = $action({
    use: [this.readGate()],
    method: "GET",
    path: "/projects/:projectId/code/repos/:slug/pulls",
    description: "List pull requests in a Lore Git repository.",
    schema: {
      params: this.repoParams,
      query: z.object({
        state: z.enum([...CODE_PULL_REQUEST_STATES, "all"]).optional(),
        headRef: z.text({ maxLength: 255 }).optional(),
        baseRef: z.text({ maxLength: 255 }).optional(),
        authorId: z.uuid().optional(),
        limit: z.integer().min(1).max(200).optional(),
        offset: z.integer().min(0).optional(),
      }),
      response: z.object({
        pullRequests: z.array(codePullRequestSummarySchema),
        total: z.integer(),
      }),
    },
    handler: async ({ params, query, user, url }) => {
      const repo = await this.access.repository(
        params.projectId,
        params.slug,
        user,
      );
      return this.pullRequests.list(repo, {
        ...query,
        baseUrl: this.repositories.baseUrl(url),
      });
    },
  });

  createCodePullRequest = $action({
    use: [this.writeGate("create a pull request")],
    method: "POST",
    path: "/projects/:projectId/code/repos/:slug/pulls",
    description: "Create a pull request in a Lore Git repository.",
    schema: {
      params: this.repoParams,
      body: codePullRequestCreateSchema,
      response: codePullRequestDetailSchema,
    },
    handler: async ({ params, body, user, url }) => {
      const repo = await this.access.repository(
        params.projectId,
        params.slug,
        user,
      );
      return this.pullRequests.create(repo, user, body, {
        baseUrl: this.repositories.baseUrl(url),
      });
    },
  });

  getCodePullRequest = $action({
    use: [this.readGate()],
    method: "GET",
    path: "/projects/:projectId/code/repos/:slug/pulls/:number",
    description:
      "Get a Lore pull request with its comments, reviews, and commit statuses.",
    schema: {
      params: this.prParams,
      response: codePullRequestDetailSchema,
    },
    handler: async ({ params, user, url }) => {
      const repo = await this.access.repository(
        params.projectId,
        params.slug,
        user,
      );
      return this.pullRequests.get(repo, params.number, {
        baseUrl: this.repositories.baseUrl(url),
      });
    },
  });

  updateCodePullRequest = $action({
    use: [this.writeGate("update a pull request")],
    method: "PATCH",
    path: "/projects/:projectId/code/repos/:slug/pulls/:number",
    description: "Update a Lore pull request's title, body, or base branch.",
    schema: {
      params: this.prParams,
      body: codePullRequestUpdateSchema,
      response: codePullRequestDetailSchema,
    },
    handler: async ({ params, body, user, url }) => {
      const repo = await this.access.repository(
        params.projectId,
        params.slug,
        user,
      );
      return this.pullRequests.update(repo, params.number, user, body, {
        baseUrl: this.repositories.baseUrl(url),
      });
    },
  });

  setCodePullRequestReady = $action({
    use: [this.writeGate("change pull request draft state")],
    method: "POST",
    path: "/projects/:projectId/code/repos/:slug/pulls/:number/ready",
    description:
      "Mark a pull request ready for review, or convert it back to draft.",
    schema: {
      params: this.prParams,
      body: z.object({ draft: z.boolean().optional() }),
      response: codePullRequestDetailSchema,
    },
    handler: async ({ params, body, user, url }) => {
      const repo = await this.access.repository(
        params.projectId,
        params.slug,
        user,
      );
      return this.pullRequests.setReady(
        repo,
        params.number,
        user,
        body.draft === true,
        { baseUrl: this.repositories.baseUrl(url) },
      );
    },
  });

  closeCodePullRequest = $action({
    use: [this.writeGate("close or reopen a pull request")],
    method: "POST",
    path: "/projects/:projectId/code/repos/:slug/pulls/:number/close",
    description: "Close an open pull request, or reopen a closed pull request.",
    schema: {
      params: this.prParams,
      body: z.object({ reopen: z.boolean().optional() }),
      response: codePullRequestDetailSchema,
    },
    handler: async ({ params, body, user, url }) => {
      const repo = await this.access.repository(
        params.projectId,
        params.slug,
        user,
      );
      return this.pullRequests.close(
        repo,
        params.number,
        user,
        body.reopen === true,
        { baseUrl: this.repositories.baseUrl(url) },
      );
    },
  });

  mergeCodePullRequest = $action({
    use: [this.writeGate("merge a pull request")],
    method: "POST",
    path: "/projects/:projectId/code/repos/:slug/pulls/:number/merge",
    description:
      "Merge an open pull request using fast-forward or squash strategy.",
    schema: {
      params: this.prParams,
      body: codePullRequestMergeSchema,
      response: codePullRequestMergeResultSchema,
    },
    handler: async ({ params, body, user, url }) => {
      const repo = await this.access.repository(
        params.projectId,
        params.slug,
        user,
      );
      return this.pullRequests.merge(repo, params.number, user, body, {
        baseUrl: this.repositories.baseUrl(url),
      });
    },
  });

  createCodePullRequestComment = $action({
    use: [this.writeGate("comment on a pull request")],
    method: "POST",
    path: "/projects/:projectId/code/repos/:slug/pulls/:number/comments",
    description:
      "Add a general comment, inline diff comment, or thread reply to a pull request.",
    schema: {
      params: this.prParams,
      body: codePullRequestCommentCreateSchema,
      response: codePullRequestCommentSchema,
    },
    handler: async ({ params, body, user }) => {
      const repo = await this.access.repository(
        params.projectId,
        params.slug,
        user,
      );
      return this.pullRequests.createComment(repo, params.number, user, body);
    },
  });

  resolveCodePullRequestComment = $action({
    use: [this.writeGate("resolve a pull request comment")],
    method: "POST",
    path: "/projects/:projectId/code/repos/:slug/pulls/:number/comments/:commentId/resolve",
    description: "Resolve or unresolve a root pull request comment thread.",
    schema: {
      params: this.prParams.extend({ commentId: z.uuid() }),
      body: z.object({ resolved: z.boolean() }),
      response: codePullRequestCommentSchema,
    },
    handler: async ({ params, body, user }) => {
      const repo = await this.access.repository(
        params.projectId,
        params.slug,
        user,
      );
      return this.pullRequests.resolveComment(
        repo,
        params.number,
        params.commentId,
        user,
        body.resolved,
      );
    },
  });

  createCodePullRequestReview = $action({
    use: [this.writeGate("review a pull request")],
    method: "POST",
    path: "/projects/:projectId/code/repos/:slug/pulls/:number/reviews",
    description:
      "Submit an approved, changes_requested, or commented review on a pull request.",
    schema: {
      params: this.prParams,
      body: codePullRequestReviewCreateSchema,
      response: codePullRequestReviewSchema,
    },
    handler: async ({ params, body, user }) => {
      const repo = await this.access.repository(
        params.projectId,
        params.slug,
        user,
      );
      return this.pullRequests.createReview(repo, params.number, user, body);
    },
  });

  listCodeCommitStatuses = $action({
    use: [this.readGate()],
    method: "GET",
    path: "/projects/:projectId/code/repos/:slug/statuses/:sha",
    description: "List commit statuses recorded for a commit sha.",
    schema: {
      params: this.repoParams.extend({
        sha: z.text({ minLength: 40, maxLength: 40 }),
      }),
      response: z.object({ statuses: z.array(codeCommitStatusSchema) }),
    },
    handler: async ({ params, user }) => {
      const repo = await this.access.repository(
        params.projectId,
        params.slug,
        user,
      );
      return {
        statuses: await this.pullRequests.listStatuses(repo, params.sha),
      };
    },
  });

  setCodeCommitStatus = $action({
    use: [this.writeGate("set a commit status")],
    method: "POST",
    path: "/projects/:projectId/code/repos/:slug/statuses/:sha",
    description: "Create or update a commit status for a commit sha.",
    schema: {
      params: this.repoParams.extend({
        sha: z.text({ minLength: 40, maxLength: 40 }),
      }),
      body: codeCommitStatusSetSchema,
      response: codeCommitStatusSchema,
    },
    handler: async ({ params, body, user }) => {
      const repo = await this.access.repository(
        params.projectId,
        params.slug,
        user,
      );
      return this.pullRequests.setStatus(repo, params.sha, user, body);
    },
  });
}
