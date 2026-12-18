import { ProjectTools } from "@lore/core/mcp";
import { $inject, AlephaError, z } from "alepha";
import { $tool } from "alepha/mcp";
import { BadRequestError } from "alepha/server";

import { CodeBrowserController } from "../../api/controllers/CodeBrowserController.ts";
import { CodePullRequestController } from "../../api/controllers/CodePullRequestController.ts";
import { GitRepositoryController } from "../../api/controllers/GitRepositoryController.ts";
import {
  codeStatusSetParamsSchema,
  prCloseParamsSchema,
  prCommentParamsSchema,
  prCreateParamsSchema,
  prGetParamsSchema,
  prListParamsSchema,
  prMergeParamsSchema,
  prReadyParamsSchema,
  prReviewParamsSchema,
  prUpdateParamsSchema,
} from "../schemas/prSchemas.ts";

/**
 * Pure MCP tools for native Lore pull requests, reviews, inline comments, and
 * commit statuses (#Q5444, #E225), 1:1 with `lore pr` and `lore code status`.
 *
 * Delegates every read and write through `CodePullRequestController`,
 * `CodeBrowserController`, and `GitRepositoryController` so project pinning,
 * capability gates, rank checks, and job-key guardrails stay single-sourced.
 */
export class CodePullRequestTools {
  /**
   * Maximum unified diff bytes returned by `pr_get({ diff: true })`, matching
   * `JobTools.READ_LOG_MAX_BYTES` (512 KiB).
   */
  public static readonly MAX_DIFF_BYTES = 512 * 1024;

  protected readonly prs = $inject(CodePullRequestController);
  protected readonly browser = $inject(CodeBrowserController);
  protected readonly repositories = $inject(GitRepositoryController);
  protected readonly projects = $inject(ProjectTools);

  protected readonly anything = z.record(z.text(), z.any());

  protected async target(params: {
    project?: number;
    project_name?: string;
    repo?: string;
  }): Promise<{ projectId: number; slug: string }> {
    const projectId = await this.projects.resolveProjectId(
      params.project,
      params.project_name,
    );
    if (params.repo) return { projectId, slug: params.repo };
    const { repositories } = await this.repositories.listGitRepositories({
      params: { projectId },
      query: {},
    });
    const found =
      repositories.find((it) => {
        try {
          return new URL(it.cloneUrl).pathname === `/${it.slug}.git`;
        } catch {
          return false;
        }
      }) ?? (repositories.length === 1 ? repositories[0] : undefined);
    if (!found) {
      throw new AlephaError(
        repositories.length === 0
          ? "This project has no repository yet."
          : `Name the repository: ${repositories.map((it) => it.slug).join(", ")}.`,
      );
    }
    return { projectId, slug: found.slug };
  }

  protected async renderBoundedDiff(
    target: { projectId: number; slug: string },
    baseRef: string,
    headSha: string,
  ): Promise<{ diff: string; diffTruncated: boolean }> {
    const compare = await this.browser
      .getCodeCompare({
        params: target,
        query: { base: baseRef, head: headSha },
      })
      .catch(() => undefined);
    const from = compare?.mergeBase ?? baseRef;
    const chunks: string[] = [];
    let bytes = 0;
    let truncated = false;
    const encoder = new TextEncoder();

    const append = (text: string): boolean => {
      const size = encoder.encode(text).byteLength;
      if (bytes + size > CodePullRequestTools.MAX_DIFF_BYTES) {
        const remaining = CodePullRequestTools.MAX_DIFF_BYTES - bytes;
        if (remaining > 0) {
          const slice = Buffer.from(text, "utf8")
            .subarray(0, remaining)
            .toString("utf8");
          const lastNl = slice.lastIndexOf("\n");
          chunks.push(lastNl > 0 ? slice.slice(0, lastNl + 1) : slice);
        }
        truncated = true;
        return false;
      }
      chunks.push(text);
      bytes += size;
      return true;
    };

    for (let page = 0; !truncated; page++) {
      const diffPage = await this.browser.getCodeDiff({
        params: target,
        query: { from, to: headSha, page },
      });
      for (const summary of diffPage.files) {
        const file =
          summary.status === "pending" || summary.status === "collapsed"
            ? await this.browser.getCodeDiffFile({
                params: target,
                query: { from, to: headSha, path: summary.path },
              })
            : summary;
        const oldPath = file.oldPath ?? file.path;
        const header = `diff --git a/${oldPath} b/${file.path}\n`;
        if (!append(header)) break;
        if (file.status === "binary") {
          if (
            !append(`Binary files a/${oldPath} and b/${file.path} differ\n`)
          ) {
            break;
          }
          continue;
        }
        if (file.status === "too_large") {
          if (!append(`File ${file.path} is too large to diff inline.\n`)) {
            break;
          }
          continue;
        }
        for (const hunk of file.hunks ?? []) {
          const block = [
            `@@ -${hunk.oldStart},${hunk.oldLines} +${hunk.newStart},${hunk.newLines} @@`,
            ...hunk.lines.map(
              (line) =>
                `${line.kind === "add" ? "+" : line.kind === "del" ? "-" : " "}${line.text}`,
            ),
            "",
          ].join("\n");
          if (!append(block)) break;
        }
        if (truncated) break;
      }
      if ((diffPage.page + 1) * diffPage.pageSize >= diffPage.total) break;
    }

    return { diff: chunks.join(""), diffTruncated: truncated };
  }

  pr_create = $tool({
    title: "Create a pull request",
    description:
      "Open a pull request in a Lore Git repository (`lore pr create`). Defaults to the project's connected/only repository and its default base branch.",
    annotations: { readOnlyHint: false, idempotentHint: false },
    schema: { params: prCreateParamsSchema, result: this.anything },
    handler: async ({ params }) => {
      const target = await this.target(params);
      return (await this.prs.createCodePullRequest({
        params: target,
        body: {
          title: params.title,
          headRef: params.head,
          ...(params.base !== undefined ? { baseRef: params.base } : {}),
          ...(params.body !== undefined ? { body: params.body } : {}),
          ...(params.draft !== undefined ? { draft: params.draft } : {}),
        },
      })) as any;
    },
  });

  pr_get = $tool({
    title: "Get a pull request",
    description:
      "Read a Lore pull request's metadata, reviews, comments, commit statuses, and optionally its unified diff (`diff: true`, bounded to 512 KiB). `lore pr get <number>`.",
    annotations: { readOnlyHint: true, idempotentHint: true },
    schema: { params: prGetParamsSchema, result: this.anything },
    handler: async ({ params }) => {
      const target = await this.target(params);
      const detail = await this.prs.getCodePullRequest({
        params: { ...target, number: params.number },
      });
      if (!params.diff) return detail as any;
      const rendered = await this.renderBoundedDiff(
        target,
        detail.baseRef,
        detail.headSha,
      );
      return {
        ...detail,
        diff: rendered.diff,
        ...(rendered.diffTruncated ? { diffTruncated: true } : {}),
      } as any;
    },
  });

  pr_list = $tool({
    title: "List pull requests",
    description:
      "List pull requests of a Lore Git repository with optional state, branch, and author filters. `lore pr list`.",
    annotations: { readOnlyHint: true, idempotentHint: true },
    schema: { params: prListParamsSchema, result: this.anything },
    handler: async ({ params }) => {
      const target = await this.target(params);
      return (await this.prs.listCodePullRequests({
        params: target,
        query: {
          ...(params.state !== undefined ? { state: params.state } : {}),
          ...(params.head !== undefined ? { headRef: params.head } : {}),
          ...(params.base !== undefined ? { baseRef: params.base } : {}),
          ...(params.author !== undefined ? { authorId: params.author } : {}),
          ...(params.limit !== undefined ? { limit: params.limit } : {}),
          ...(params.offset !== undefined ? { offset: params.offset } : {}),
        },
      })) as any;
    },
  });

  pr_update = $tool({
    title: "Update a pull request",
    description:
      "Update a Lore pull request's title, body, or base branch. `lore pr update <number>`.",
    annotations: { readOnlyHint: false, idempotentHint: true },
    schema: { params: prUpdateParamsSchema, result: this.anything },
    handler: async ({ params }) => {
      const target = await this.target(params);
      return (await this.prs.updateCodePullRequest({
        params: { ...target, number: params.number },
        body: {
          ...(params.title !== undefined ? { title: params.title } : {}),
          ...(params.body !== undefined ? { body: params.body } : {}),
          ...(params.base !== undefined ? { baseRef: params.base } : {}),
        },
      })) as any;
    },
  });

  pr_ready = $tool({
    title: "Mark a pull request ready or draft",
    description:
      "Mark a draft Lore pull request ready for review, or pass `draft: true` to convert it back to draft. `lore pr ready <number>`.",
    annotations: { readOnlyHint: false, idempotentHint: true },
    schema: { params: prReadyParamsSchema, result: this.anything },
    handler: async ({ params }) => {
      const target = await this.target(params);
      return (await this.prs.setCodePullRequestReady({
        params: { ...target, number: params.number },
        body: params.draft !== undefined ? { draft: params.draft } : {},
      })) as any;
    },
  });

  pr_comment = $tool({
    title: "Comment on a pull request",
    description:
      "Post a general comment, an inline diff comment (`path`, `side`, `line`), a thread reply (`parentId`), or resolve/unresolve a root comment (`commentId` + `resolved`). `lore pr comment <number>`.",
    annotations: { readOnlyHint: false, idempotentHint: false },
    schema: { params: prCommentParamsSchema, result: this.anything },
    handler: async ({ params }) => {
      const target = await this.target(params);
      if (params.commentId !== undefined) {
        if (params.resolved === undefined) {
          throw new BadRequestError(
            "Provide `resolved: true` or `resolved: false` when passing `commentId`.",
          );
        }
        return (await this.prs.resolveCodePullRequestComment({
          params: {
            ...target,
            number: params.number,
            commentId: params.commentId,
          },
          body: { resolved: params.resolved },
        })) as any;
      }
      if (!params.body) {
        throw new BadRequestError(
          "Provide `body` to post a comment, or `commentId` with `resolved` to toggle resolution.",
        );
      }
      return (await this.prs.createCodePullRequestComment({
        params: { ...target, number: params.number },
        body: {
          body: params.body,
          ...(params.path !== undefined ? { path: params.path } : {}),
          ...(params.side !== undefined ? { side: params.side } : {}),
          ...(params.line !== undefined ? { line: params.line } : {}),
          ...(params.parentId !== undefined
            ? { parentId: params.parentId }
            : {}),
        },
      })) as any;
    },
  });

  pr_review = $tool({
    title: "Review a pull request",
    description:
      "Submit an `approved`, `changes_requested`, or `commented` review on a Lore pull request. `lore pr review <number>`.",
    annotations: { readOnlyHint: false, idempotentHint: false },
    schema: { params: prReviewParamsSchema, result: this.anything },
    handler: async ({ params }) => {
      const target = await this.target(params);
      return (await this.prs.createCodePullRequestReview({
        params: { ...target, number: params.number },
        body: {
          state: params.state,
          ...(params.body !== undefined ? { body: params.body } : {}),
        },
      })) as any;
    },
  });

  pr_close = $tool({
    title: "Close or reopen a pull request",
    description:
      "Close an open Lore pull request, or pass `reopen: true` to reopen a closed pull request. `lore pr close <number>`.",
    annotations: { readOnlyHint: false, idempotentHint: true },
    schema: { params: prCloseParamsSchema, result: this.anything },
    handler: async ({ params }) => {
      const target = await this.target(params);
      return (await this.prs.closeCodePullRequest({
        params: { ...target, number: params.number },
        body: params.reopen !== undefined ? { reopen: params.reopen } : {},
      })) as any;
    },
  });

  pr_merge = $tool({
    title: "Merge a pull request",
    description:
      "Merge an open Lore pull request via `ff` (default) or `squash`. Refused under agent job keys and chat sessions: Lore's lander or a member merges pull requests. `lore pr merge <number>`.",
    annotations: { readOnlyHint: false, idempotentHint: false },
    schema: { params: prMergeParamsSchema, result: this.anything },
    handler: async ({ params }) => {
      const target = await this.target(params);
      return (await this.prs.mergeCodePullRequest({
        params: { ...target, number: params.number },
        body: {
          ...(params.strategy !== undefined
            ? { strategy: params.strategy }
            : {}),
          ...(params.expectedHeadSha !== undefined
            ? { expectedHeadSha: params.expectedHeadSha }
            : {}),
          ...(params.deleteBranch !== undefined
            ? { deleteBranch: params.deleteBranch }
            : {}),
          ...(params.commitMessage !== undefined
            ? { commitMessage: params.commitMessage }
            : {}),
        },
      })) as any;
    },
  });

  code_status_set = $tool({
    title: "Set a commit status",
    description:
      "Upsert a commit check status (`pending`, `passing`, `failing`) on a 40-char commit sha. Refused under agent job keys and chat sessions. `lore code status <sha>`.",
    annotations: { readOnlyHint: false, idempotentHint: true },
    schema: { params: codeStatusSetParamsSchema, result: this.anything },
    handler: async ({ params }) => {
      const target = await this.target(params);
      return (await this.prs.setCodeCommitStatus({
        params: { ...target, sha: params.sha },
        body: {
          context: params.context,
          state: params.state,
          ...(params.description !== undefined
            ? { description: params.description }
            : {}),
          ...(params.targetUrl !== undefined
            ? { targetUrl: params.targetUrl }
            : {}),
        },
      })) as any;
    },
  });
}
