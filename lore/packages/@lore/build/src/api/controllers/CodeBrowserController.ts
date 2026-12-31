import { $ownsProject } from "@lore/core/api";
import { $inject, z } from "alepha";
import { $action, BadRequestError, NotFoundError } from "alepha/server";
import { FileSystemProvider } from "alepha/system";

import { codeBlameSchema } from "../schemas/codeBlameSchema.ts";
import { codeBranchSchema } from "../schemas/codeBranchSchema.ts";
import { codeCommitContextSchema } from "../schemas/codeCommitContextSchema.ts";
import { codeCommitDetailSchema } from "../schemas/codeCommitDetailSchema.ts";
import { codeCommitStatSchema } from "../schemas/codeCommitStatSchema.ts";
import { codeCompareSchema } from "../schemas/codeCompareSchema.ts";
import { codeDeploymentSchema } from "../schemas/codeDeploymentSchema.ts";
import { codeDiffFileSchema } from "../schemas/codeDiffFileSchema.ts";
import { codeDiffSchema } from "../schemas/codeDiffSchema.ts";
import { codeDiffStatSchema } from "../schemas/codeDiffStatSchema.ts";
import { codeFileSchema } from "../schemas/codeFileSchema.ts";
import { codeLocationQuerySchema } from "../schemas/codeLocationQuerySchema.ts";
import { codeLogSchema } from "../schemas/codeLogSchema.ts";
import { codePathsSchema } from "../schemas/codePathsSchema.ts";
import { codeRepositoryDetailSchema } from "../schemas/codeRepositoryDetailSchema.ts";
import { codeSinceTagSchema } from "../schemas/codeSinceTagSchema.ts";
import { codeTagCommitsSchema } from "../schemas/codeTagCommitsSchema.ts";
import { codeTagSchema } from "../schemas/codeTagSchema.ts";
import { codeTreeCommitsSchema } from "../schemas/codeTreeCommitsSchema.ts";
import { codeTreeSchema } from "../schemas/codeTreeSchema.ts";
import { CodeBrowserService } from "../services/CodeBrowserService.ts";
import { CodeDiffService } from "../services/CodeDiffService.ts";
import { CodeReadAccess } from "../services/CodeReadAccess.ts";
import { CodeWorkspaceService } from "../services/CodeWorkspaceService.ts";
import { GitRepositoryService } from "../services/GitRepositoryService.ts";

/**
 * The code browser's reads (#E167): what the pages under `/<project>/code`
 * and the `code_*` tools call.
 *
 * Every action is `code:read` (`$ownsProject`) and 404s with Build's
 * `repositories` off or for a repository a job key is not pinned to
 * (`CodeReadAccess`). Action names are the CLI's wire contract.
 */
export class CodeBrowserController {
  protected readonly access = $inject(CodeReadAccess);
  protected readonly browser = $inject(CodeBrowserService);
  protected readonly repositories = $inject(GitRepositoryService);
  protected readonly fs = $inject(FileSystemProvider);
  protected readonly diffs = $inject(CodeDiffService);
  protected readonly workspace = $inject(CodeWorkspaceService);

  protected readonly repoParams = z.object({
    projectId: z.integer(),
  });

  protected readGate = () =>
    $ownsProject({ param: "projectId", requires: "code:read" });
  protected writeGate = (action: string) =>
    $ownsProject({
      param: "projectId",
      requires: "code:write",
      capability: { key: "build", action },
    });

  getGitRepository = $action({
    use: [this.readGate()],
    method: "GET",
    path: "/projects/:projectId/code/repo",
    description:
      "The project's Lore Git repository: branches, tags and the default branch's last commit.",
    schema: {
      params: this.repoParams,
      response: codeRepositoryDetailSchema,
    },
    handler: async ({ params, user, url }) => {
      const row = await this.access.repository(params.projectId, user);
      return this.browser.detail(row, this.repositories.baseUrl(url));
    },
  });

  getCodeTree = $action({
    use: [this.readGate()],
    method: "GET",
    path: "/projects/:projectId/code/tree",
    description:
      "One directory of a repository at a revision, folders first, with its README.",
    schema: {
      params: this.repoParams,
      query: codeLocationQuerySchema,
      response: codeTreeSchema,
    },
    handler: async ({ params, query, user }) => {
      const row = await this.access.repository(params.projectId, user);
      return this.browser.tree(row, query);
    },
  });

  /**
   * A POST because it names the entries to look up, which a directory may
   * hold hundreds of: a read all the same.
   */
  getCodeTreeCommits = $action({
    use: [this.readGate()],
    method: "POST",
    path: "/projects/:projectId/code/tree-commits",
    description:
      "The last commit that touched each named entry of a directory, from the commit index.",
    schema: {
      params: this.repoParams,
      body: codeLocationQuerySchema.extend({
        names: z.array(z.text({ maxLength: 1024 })).max(2000),
      }),
      response: codeTreeCommitsSchema,
    },
    handler: async ({ params, body, user }) => {
      const row = await this.access.repository(params.projectId, user);
      const { names, ...location } = body;
      return this.browser.lastCommits(row, location, names, user);
    },
  });

  getCodeFile = $action({
    use: [this.readGate()],
    method: "GET",
    path: "/projects/:projectId/code/file",
    description:
      "One file of a repository at a revision, as text, or why not (binary, too large).",
    schema: {
      params: this.repoParams,
      query: codeLocationQuerySchema,
      response: codeFileSchema,
    },
    handler: async ({ params, query, user }) => {
      const row = await this.access.repository(params.projectId, user);
      return this.browser.file(row, query);
    },
  });

  /**
   * A file's bytes, `/raw/<revision>/<path>` (#Q4134): the download link,
   * and the `src` of a README's images.
   *
   * ⚠️ Repository content on Lore's own origin is stored XSS waiting: an
   * HTML or SVG file opened here would run with the reader's session. So
   * every answer is `Content-Disposition: attachment` (`z.file()` sets it
   * whatever the type; an `<img>` still draws an image), `nosniff`, and a
   * sandboxing CSP, so even a browser that renders it runs nothing.
   */
  downloadCodeRaw = $action({
    use: [this.readGate()],
    method: "GET",
    path: "/projects/:projectId/code/raw/*",
    description: "A file's bytes at a revision, as a download.",
    schema: {
      params: this.repoParams.extend({ "*": z.text({ maxLength: 4096 }) }),
      response: z.file(),
    },
    handler: async ({ params, user, reply }) => {
      const row = await this.access.repository(params.projectId, user);
      let at: string;
      try {
        at = decodeURIComponent(params["*"]);
      } catch {
        throw new BadRequestError("Invalid path encoding.");
      }
      const { path, bytes } = await this.browser.raw(row, { at });
      reply.setHeader("x-content-type-options", "nosniff");
      reply.setHeader("content-security-policy", "sandbox");
      reply.setHeader("cache-control", "private, no-cache");
      return this.fs.createFile({
        buffer: bytes,
        name: path.slice(path.lastIndexOf("/") + 1),
      });
    },
  });

  /**
   * Two revisions' shas, or a 404: `from` omitted is the empty tree.
   */
  protected async pair(
    row: Awaited<ReturnType<CodeReadAccess["repository"]>>,
    from: string | undefined,
    to: string,
  ): Promise<{ from?: string; to: string }> {
    const [a, b] = await Promise.all([
      from ? this.browser.revisionOf(row, from) : undefined,
      this.browser.revisionOf(row, to),
    ]);
    if ((from && !a) || !b) {
      throw new NotFoundError("No such revision in this repository.");
    }
    return { from: a?.sha, to: b.sha };
  }

  getCodeDiff = $action({
    use: [this.readGate()],
    method: "GET",
    path: "/projects/:projectId/code/diff",
    description:
      "The diff between two revisions, a page of files with the first files' hunks; `from` omitted diffs from the empty tree.",
    schema: {
      params: this.repoParams,
      query: z.object({
        from: z.text({ maxLength: 255 }).optional(),
        to: z.text({ maxLength: 255 }),
        page: z.integer().min(0).optional(),
      }),
      response: codeDiffSchema,
    },
    handler: async ({ params, query, user }) => {
      const row = await this.access.repository(params.projectId, user);
      const pair = await this.pair(row, query.from, query.to);
      return this.diffs.diff(row.backendRef, pair.from, pair.to, {
        page: query.page,
      });
    },
  });

  getCodeDiffFile = $action({
    use: [this.readGate()],
    method: "GET",
    path: "/projects/:projectId/code/diff/file",
    description: "One file's hunks in the diff between two revisions.",
    schema: {
      params: this.repoParams,
      query: z.object({
        from: z.text({ maxLength: 255 }).optional(),
        to: z.text({ maxLength: 255 }),
        path: z.text({ maxLength: 4096 }),
      }),
      response: codeDiffFileSchema,
    },
    handler: async ({ params, query, user }) => {
      const row = await this.access.repository(params.projectId, user);
      const pair = await this.pair(row, query.from, query.to);
      const file = await this.diffs.file(
        row.backendRef,
        pair.from,
        pair.to,
        query.path,
      );
      if (!file) throw new NotFoundError(`${query.path} is not in this diff.`);
      return file;
    },
  });

  /**
   * Lines of a blob, for the context a diff hides between two hunks.
   */
  getCodeBlobLines = $action({
    use: [this.readGate()],
    method: "GET",
    path: "/projects/:projectId/code/blobs/:sha/lines",
    description: "Lines start to end (1-based, inclusive) of a blob.",
    schema: {
      params: this.repoParams.extend({
        sha: z.text({ minLength: 40, maxLength: 40 }),
      }),
      query: z.object({
        start: z.integer().min(1),
        end: z.integer().min(1),
      }),
      response: z.object({ lines: z.array(z.string()) }),
    },
    handler: async ({ params, query, user }) => {
      const row = await this.access.repository(params.projectId, user);
      const lines = await this.diffs.lines(
        row.backendRef,
        params.sha,
        query.start,
        Math.min(query.end, query.start + 1000),
      );
      if (!lines) throw new NotFoundError("No such text blob.");
      return { lines };
    },
  });

  getCodeLog = $action({
    use: [this.readGate()],
    method: "GET",
    path: "/projects/:projectId/code/log",
    description:
      "A revision's history, optionally of one file or folder, a page of 30 newest first, each commit with its quests; `by` keeps people's or bots' commits, `type` one kind of change.",
    schema: {
      params: this.repoParams,
      query: codeLocationQuerySchema.extend({
        page: z.integer().min(0).optional(),
        limit: z.integer().min(1).max(100).optional(),
        by: z.enum(["people", "bots"]).optional(),
        type: z.text({ maxLength: 20 }).optional(),
      }),
      response: codeLogSchema,
    },
    handler: async ({ params, query, user }) => {
      const row = await this.access.repository(params.projectId, user);
      const { page, limit, by, type, ...location } = query;
      return this.browser.log(row, location, { page, limit, by, type, user });
    },
  });

  getCodeCommit = $action({
    use: [this.readGate()],
    method: "GET",
    path: "/projects/:projectId/code/commits/:sha",
    description:
      "One commit, by a full sha or a unique prefix: its message, author, committer, parents and quests.",
    schema: {
      params: this.repoParams.extend({
        sha: z.text({ minLength: 4, maxLength: 40 }),
      }),
      response: codeCommitDetailSchema,
    },
    handler: async ({ params, user }) => {
      const row = await this.access.repository(params.projectId, user);
      return this.browser.commitOf(row, params.sha);
    },
  });

  listCodeBranches = $action({
    use: [this.readGate()],
    method: "GET",
    path: "/projects/:projectId/code/branches",
    description:
      "Every branch with its last commit and how far it is ahead of and behind the default branch (capped at 100).",
    schema: {
      params: this.repoParams,
      response: z.object({ branches: z.array(codeBranchSchema) }),
    },
    handler: async ({ params, user }) => {
      const row = await this.access.repository(params.projectId, user);
      return { branches: await this.browser.branches(row, user) };
    },
  });

  listCodeTags = $action({
    use: [this.readGate()],
    method: "GET",
    path: "/projects/:projectId/code/tags",
    description: "Every tag with the commit it points at.",
    schema: {
      params: this.repoParams,
      response: z.object({ tags: z.array(codeTagSchema) }),
    },
    handler: async ({ params, user }) => {
      const row = await this.access.repository(params.projectId, user);
      return { tags: await this.browser.tags(row) };
    },
  });

  listCodeTagCommits = $action({
    use: [this.readGate()],
    method: "GET",
    path: "/projects/:projectId/code/tags/commits",
    description:
      "What each of a few tags brought since the one before it, the latest first, from the tag named `from` on.",
    schema: {
      params: this.repoParams,
      query: z.object({
        from: z.text({ maxLength: 255 }).optional(),
        limit: z.integer().min(1).max(10).optional(),
      }),
      response: z.object({ tags: z.array(codeTagCommitsSchema) }),
    },
    handler: async ({ params, query, user }) => {
      const row = await this.access.repository(params.projectId, user);
      return { tags: await this.browser.tagCommits(row, query, user) };
    },
  });

  getCodeCompare = $action({
    use: [this.readGate()],
    method: "GET",
    path: "/projects/:projectId/code/compare",
    description:
      "Two revisions compared: their merge base, the commits head has since it, and how far each is ahead (capped at 100).",
    schema: {
      params: this.repoParams,
      query: z.object({
        base: z.text({ maxLength: 255 }),
        head: z.text({ maxLength: 255 }),
      }),
      response: codeCompareSchema,
    },
    handler: async ({ params, query, user }) => {
      const row = await this.access.repository(params.projectId, user);
      return this.browser.compare(row, query.base, query.head, user);
    },
  });

  /**
   * Needs `code:write`, a Member's, as a push does; never the default
   * branch.
   */
  deleteCodeBranch = $action({
    use: [this.writeGate("delete a branch")],
    method: "DELETE",
    path: "/projects/:projectId/code/branches",
    description: "Delete a branch that is not the default one.",
    schema: {
      params: this.repoParams,
      query: z.object({ name: z.text({ maxLength: 255 }) }),
      response: z.object({ ok: z.boolean() }),
    },
    handler: async ({ params, query, user }) => {
      const row = await this.access.repository(params.projectId, user);
      await this.browser.deleteBranch(row, query.name, user);
      return { ok: true };
    },
  });

  getCodeBlame = $action({
    use: [this.readGate()],
    method: "GET",
    path: "/projects/:projectId/code/blame",
    description:
      "A file's blame at a revision: each run of lines with its commit and the quests behind it; pending while a long walk finishes.",
    schema: {
      params: this.repoParams,
      query: codeLocationQuerySchema,
      response: codeBlameSchema,
    },
    handler: async ({ params, query, user }) => {
      const row = await this.access.repository(params.projectId, user);
      return this.browser.blame(row, query, user);
    },
  });

  getCodePaths = $action({
    use: [this.readGate()],
    method: "GET",
    path: "/projects/:projectId/code/paths",
    description:
      "Every file's path at a revision, and the files its latest commits changed.",
    schema: {
      params: this.repoParams,
      query: codeLocationQuerySchema,
      response: codePathsSchema,
    },
    handler: async ({ params, query, user }) => {
      const row = await this.access.repository(params.projectId, user);
      return this.workspace.paths(row, query);
    },
  });

  getCodeSinceTag = $action({
    use: [this.readGate()],
    method: "GET",
    path: "/projects/:projectId/code/since-tag",
    description:
      "What a revision has that the newest tag of its history does not: commits, files and lines.",
    schema: {
      params: this.repoParams,
      query: codeLocationQuerySchema,
      response: codeSinceTagSchema,
    },
    handler: async ({ params, query, user }) => {
      const row = await this.access.repository(params.projectId, user);
      return this.workspace.sinceTag(row, query);
    },
  });

  getCodeDiffStat = $action({
    use: [this.readGate()],
    method: "GET",
    path: "/projects/:projectId/code/diff/stat",
    description:
      "Every file two revisions differ by, with its lines added and deleted and no hunk; `from` omitted is the empty tree.",
    schema: {
      params: this.repoParams,
      query: z.object({
        from: z.text({ maxLength: 255 }).optional(),
        to: z.text({ maxLength: 255 }),
      }),
      response: codeDiffStatSchema,
    },
    handler: async ({ params, query, user }) => {
      const row = await this.access.repository(params.projectId, user);
      const pair = await this.pair(row, query.from, query.to);
      return this.workspace.diffStat(row, pair.from, pair.to);
    },
  });

  /**
   * A POST because it names a page of commits: a read all the same.
   */
  getCodeCommitStats = $action({
    use: [this.readGate()],
    method: "POST",
    path: "/projects/:projectId/code/commit-stats",
    description: "What each named commit changed, in files and lines.",
    schema: {
      params: this.repoParams,
      body: z.object({
        shas: z.array(z.text({ minLength: 40, maxLength: 40 })).max(100),
      }),
      response: z.object({ stats: z.array(codeCommitStatSchema) }),
    },
    handler: async ({ params, body, user }) => {
      const row = await this.access.repository(params.projectId, user);
      return { stats: await this.workspace.stats(row, body.shas) };
    },
  });

  getCodeCommitContext = $action({
    use: [this.readGate()],
    method: "GET",
    path: "/projects/:projectId/code/commits/:sha/context",
    description:
      "What surrounds a commit: its quests with their objectives, the job that wrote it, its Verify result, where it is deployed, its release, and the commits beside it.",
    schema: {
      params: this.repoParams.extend({
        sha: z.text({ minLength: 4, maxLength: 40 }),
      }),
      response: codeCommitContextSchema,
    },
    handler: async ({ params, user }) => {
      const row = await this.access.repository(params.projectId, user);
      return this.workspace.commitContext(row, params.sha, user);
    },
  });

  /**
   * Empty for a reader without `app:read`: the app names are Ship's.
   */
  listCodeDeployments = $action({
    use: [this.readGate()],
    method: "GET",
    path: "/projects/:projectId/code/deployments",
    description: "The commit each deployed copy of the project's apps runs.",
    schema: {
      params: this.repoParams,
      response: z.object({ deployments: z.array(codeDeploymentSchema) }),
    },
    handler: async ({ params, user }) => {
      const row = await this.access.repository(params.projectId, user);
      return { deployments: await this.workspace.deployments(row, user) };
    },
  });

  /**
   * Needs `code:write`, as deleting one does.
   */
  deleteLandedCodeBranches = $action({
    use: [this.writeGate("delete branches")],
    method: "POST",
    path: "/projects/:projectId/code/branches/delete-landed",
    description:
      "Delete the named branches that landed; one that did not is kept, with the reason.",
    schema: {
      params: this.repoParams,
      body: z.object({
        names: z
          .array(z.text({ maxLength: 255 }))
          .min(1)
          .max(200),
      }),
      response: z.object({
        deleted: z.array(z.string()),
        kept: z.array(z.object({ name: z.string(), reason: z.string() })),
      }),
    },
    handler: async ({ params, body, user }) => {
      const row = await this.access.repository(params.projectId, user);
      return this.browser.deleteLandedBranches(row, body.names, user);
    },
  });

  downloadCodeArchive = $action({
    use: [this.readGate()],
    method: "GET",
    path: "/projects/:projectId/code/archive",
    description: "A revision's files as a zip.",
    schema: {
      params: this.repoParams,
      query: codeLocationQuerySchema,
      response: z.file(),
    },
    handler: async ({ params, query, user, reply }) => {
      const row = await this.access.repository(params.projectId, user);
      const { name, stream } = await this.workspace.archive(row, query);
      reply.setHeader("x-content-type-options", "nosniff");
      reply.setHeader("cache-control", "private, no-cache");
      return this.fs.createFile({ stream, name, type: "application/zip" });
    },
  });
}
