import {
  $pageProject,
  $pageProjectSettings,
  canInProject,
  currentProjectAtom,
  hasCapability,
} from "@lore/core/web";
import { $inject, Alepha, z } from "alepha";
import { $page, NotFound, ReactRouter, Redirection } from "alepha/react/router";
import { isHttpError, NotFoundError } from "alepha/server";
import { $client } from "alepha/server/links";
import { createElement } from "react";

import type { CodeBrowserController } from "../../api/controllers/CodeBrowserController.ts";
import type { CodePullRequestController } from "../../api/controllers/CodePullRequestController.ts";
import type { GitRepositoryController } from "../../api/controllers/GitRepositoryController.ts";
import { CODE_PULL_REQUEST_STATES } from "../../api/schemas/codePullRequestStateSchema.ts";
import { currentCodeRepoAtom } from "./atoms/currentCodeRepoAtom.ts";
import {
  codeHref,
  decodeCodePath,
} from "./components/project/code/codeHref.ts";

/**
 * Build's pages (#E167, #E219): the code browser under `/<project>/code`.
 * Quality stays in `@lore/core` (`QualityRouter`).
 */
export class BuildRouter {
  alepha = $inject(Alepha);
  router = $inject(ReactRouter);
  repoApi = $client<GitRepositoryController>();
  codeApi = $client<CodeBrowserController>();
  prApi = $client<CodePullRequestController>();

  /**
   * The project, or a 404 (#Q4133, #E219): every code page needs the `build`
   * capability and `code:read`, answering 404 otherwise (matching git smart
   * HTTP and the code-read API).
   */
  protected requireCode() {
    const project = this.alepha.store.get(currentProjectAtom);
    if (
      !project ||
      !hasCapability(project, "build") ||
      !canInProject(project, "code:read")
    ) {
      throw new NotFoundError("Code is not enabled for this project");
    }
    return project;
  }

  /**
   * `/<project>/code`: the repositories, or the one repository itself when
   * the project has only one, so `/alepha/code` opens this repository.
   */
  projectCode = $pageProject({
    name: "projectCode",
    path: "/code",
    head: (_props, previous) => ({
      title: `${previous?.title ?? ""} › Code`,
    }),
    lazy: () => import("./components/project/code/CodeRepositories.tsx"),
    loader: async () => {
      const project = this.requireCode();
      const { repositories } = await this.repoApi.listGitRepositories({
        params: { projectId: project.id },
        query: { lastCommit: true },
      });
      if (repositories.length === 1) {
        throw new Redirection({
          redirect: this.router.path("codeRepoHome", {
            params: {
              projectSlug: project.slug,
              repoSlug: repositories[0]!.slug,
            },
          }),
        });
      }
      return { repositories };
    },
  });

  /**
   * One repository's shell, `/<project>/code/:repoSlug`: a plate over the
   * tabs #E167's pages mount under.
   */
  projectCodeRepo = $pageProject({
    name: "projectCodeRepo",
    path: "/code/:repoSlug",
    schema: { params: z.object({ repoSlug: z.text() }) },
    children: () => [
      this.codeRepoHome,
      this.codeRepoTree,
      this.codeRepoBlob,
      this.codeRepoCommits,
      this.codeRepoCommit,
      this.codeRepoBranches,
      this.codeRepoTags,
      this.codeRepoCompare,
      this.codeRepoBlame,
      this.codeRepoPulls,
      this.codeRepoPull,
      this.codeRepoCiRun,
    ],
    head: (_props, previous) => ({
      title: `${previous?.title ?? ""} › Code`,
    }),
    lazy: () => import("./components/project/code/CodeRepoLayout.tsx"),
    loader: async ({ params }) => {
      const project = this.requireCode();
      const detail = await this.codeApi.getGitRepository({
        params: { projectId: project.id, slug: params.repoSlug },
      });
      this.alepha.store.set(currentCodeRepoAtom, detail);
      return {};
    },
    onLeave: () => {
      this.alepha.store.set(currentCodeRepoAtom, undefined);
    },
    errorHandler: (error) => {
      if (isHttpError(error, 404)) {
        return createElement(NotFound, { style: { height: "100%" } });
      }
    },
  });

  /**
   * The repository's first tab: the default branch's root, with its README,
   * or how to push the first commit to an empty repository.
   */
  codeRepoHome = $page({
    name: "codeRepoHome",
    path: "/",
    lazy: () => import("./components/project/code/CodeRepoHome.tsx"),
    loader: async () => {
      const repo = this.currentRepo();
      if (!repo.detail.head) return { tree: undefined };
      return { tree: await this.treeAt(repo, "") };
    },
  });

  /**
   * A directory at a revision, `/tree/<revision>/<path>` (#Q4134). A
   * trailing `*` because a branch name holds slashes: the server finds the
   * longest branch or tag that prefixes the tail.
   */
  codeRepoTree = $page({
    name: "codeRepoTree",
    path: "/tree/*",
    schema: {
      params: z.object({ "*": z.text({ maxLength: 4096 }).optional() }),
    },
    head: (_props, previous) => ({
      title: `${previous?.title ?? ""} › Files`,
    }),
    lazy: () => import("./components/project/code/CodeTreePage.tsx"),
    loader: async ({ params }) => ({
      tree: await this.treeAt(this.currentRepo(), decodeCodePath(params["*"])),
    }),
  });

  /**
   * A file at a revision, `/blob/<revision>/<path>` (#Q4134). A folder
   * reached by a `blob` URL (a README's relative link to one) goes to its
   * tree instead.
   */
  codeRepoBlob = $page({
    name: "codeRepoBlob",
    path: "/blob/*",
    schema: {
      params: z.object({ "*": z.text({ maxLength: 4096 }).optional() }),
    },
    head: (_props, previous) => ({
      title: `${previous?.title ?? ""} › Files`,
    }),
    lazy: () => import("./components/project/code/CodeBlobPage.tsx"),
    loader: async ({ params }) => {
      const repo = this.currentRepo();
      const at = decodeCodePath(params["*"]);
      try {
        return {
          file: await this.codeApi.getCodeFile({
            params: { projectId: repo.projectId, slug: repo.slug },
            query: { at },
          }),
        };
      } catch (error) {
        if (!isHttpError(error, 404)) throw error;
        const tree = await this.treeAt(repo, at).catch(() => undefined);
        if (!tree) throw error;
        throw new Redirection({
          redirect: codeHref(
            "tree",
            repo.projectSlug,
            repo.slug,
            tree.revision.name,
            tree.path,
          ),
        });
      }
    },
  });

  /**
   * A revision's history, `/commits/<revision>/<path>` (#Q4136), of one
   * file or folder when the tail names a path. `?page=` pages it.
   */
  codeRepoCommits = $page({
    name: "codeRepoCommits",
    path: "/commits/*",
    schema: {
      params: z.object({ "*": z.text({ maxLength: 4096 }).optional() }),
      query: z.object({ page: z.integer().min(0).optional() }),
    },
    head: (_props, previous) => ({
      title: `${previous?.title ?? ""} › Commits`,
    }),
    lazy: () => import("./components/project/code/CodeCommitsPage.tsx"),
    loader: async ({ params, query }) => {
      const repo = this.currentRepo();
      return {
        log: await this.codeApi.getCodeLog({
          params: { projectId: repo.projectId, slug: repo.slug },
          query: { at: decodeCodePath(params["*"]), page: query.page },
        }),
      };
    },
  });

  /**
   * One commit, `/commit/:sha` (#Q4136): its message, parents, quests and
   * its diff against its first parent.
   */
  codeRepoCommit = $page({
    name: "codeRepoCommit",
    path: "/commit/:sha",
    schema: {
      params: z.object({ sha: z.text({ maxLength: 40 }) }),
      query: z.object({ page: z.integer().min(0).optional() }),
    },
    head: (_props, previous) => ({
      title: `${previous?.title ?? ""} › Commit`,
    }),
    lazy: () => import("./components/project/code/CodeCommitPage.tsx"),
    loader: async ({ params, query }) => {
      const repo = this.currentRepo();
      const ids = { projectId: repo.projectId, slug: repo.slug };
      const commit = await this.codeApi.getCodeCommit({
        params: { ...ids, sha: params.sha },
      });
      const diff = await this.codeApi.getCodeDiff({
        params: ids,
        query: { from: commit.parents[0], to: commit.sha, page: query.page },
      });
      return { commit, diff };
    },
  });

  /**
   * Every branch, its distance to the default one (#Q4137).
   */
  codeRepoBranches = $page({
    name: "codeRepoBranches",
    path: "/branches",
    head: (_props, previous) => ({
      title: `${previous?.title ?? ""} › Branches`,
    }),
    lazy: () => import("./components/project/code/CodeBranchesPage.tsx"),
  });

  /**
   * Every tag (#Q4137).
   */
  codeRepoTags = $page({
    name: "codeRepoTags",
    path: "/tags",
    head: (_props, previous) => ({
      title: `${previous?.title ?? ""} › Tags`,
    }),
    lazy: () => import("./components/project/code/CodeTagsPage.tsx"),
  });

  /**
   * `/compare/<base>...<head>` (#Q4137): a trailing `*`, since a branch name
   * holds slashes; the two sides split on `...`.
   */
  codeRepoCompare = $page({
    name: "codeRepoCompare",
    path: "/compare/*",
    schema: {
      params: z.object({ "*": z.text({ maxLength: 4096 }).optional() }),
      query: z.object({ page: z.integer().min(0).optional() }),
    },
    head: (_props, previous) => ({
      title: `${previous?.title ?? ""} › Compare`,
    }),
    lazy: () => import("./components/project/code/CodeComparePage.tsx"),
    loader: async ({ params, query }) => {
      const repo = this.currentRepo();
      const [base = "", head = ""] = decodeCodePath(params["*"]).split("...");
      if (!base || !head)
        throw new NotFoundError("Compare two revisions: <base>...<head>");
      const ids = { projectId: repo.projectId, slug: repo.slug };
      const compare = await this.codeApi.getCodeCompare({
        params: ids,
        query: { base, head },
      });
      const diff = compare.mergeBase
        ? await this.codeApi.getCodeDiff({
            params: ids,
            query: {
              from: compare.mergeBase,
              to: compare.head.sha,
              page: query.page,
            },
          })
        : undefined;
      return { compare, diff };
    },
  });

  /**
   * A file's blame, `/blame/<revision>/<path>` (#Q4138).
   */
  codeRepoBlame = $page({
    name: "codeRepoBlame",
    path: "/blame/*",
    schema: {
      params: z.object({ "*": z.text({ maxLength: 4096 }).optional() }),
    },
    head: (_props, previous) => ({
      title: `${previous?.title ?? ""} › Blame`,
    }),
    lazy: () => import("./components/project/code/CodeBlamePage.tsx"),
    loader: async ({ params }) => {
      const repo = this.currentRepo();
      return {
        blame: await this.codeApi.getCodeBlame({
          params: { projectId: repo.projectId, slug: repo.slug },
          query: { at: decodeCodePath(params["*"]) },
        }),
      };
    },
  });

  /**
   * Pull requests of a repository, `/pulls` (#Q5445).
   */
  codeRepoPulls = $page({
    name: "codeRepoPulls",
    path: "/pulls",
    schema: {
      query: z.object({
        state: z.enum([...CODE_PULL_REQUEST_STATES, "all"]).optional(),
        new: z.text().optional(),
        base: z.text({ maxLength: 255 }).optional(),
        head: z.text({ maxLength: 255 }).optional(),
      }),
    },
    head: (_props, previous) => ({
      title: `${previous?.title ?? ""} › Pull requests`,
    }),
    lazy: () => import("./components/project/code/CodePullRequestsPage.tsx"),
    loader: async ({ query }) => {
      this.currentRepo();
      return {
        initialState: query.state ?? "open",
        openCreate: query.new === "1" || query.new === "true",
        initialBase: query.base,
        initialHead: query.head,
      };
    },
  });

  /**
   * One pull request, `/pulls/:number` (#Q5445).
   */
  codeRepoPull = $page({
    name: "codeRepoPull",
    path: "/pulls/:number",
    schema: {
      params: z.object({ number: z.integer().min(1) }),
      query: z.object({
        tab: z.enum(["overview", "commits", "files"]).optional(),
        page: z.integer().min(0).optional(),
      }),
    },
    head: (props, previous) => ({
      title: `${previous?.title ?? ""} › PR #${props.pullRequest.number}`,
    }),
    lazy: () => import("./components/project/code/CodePullRequestPage.tsx"),
    loader: async ({ params, query }) => {
      const repo = this.currentRepo();
      const pullRequest = await this.prApi.getCodePullRequest({
        params: {
          projectId: repo.projectId,
          slug: repo.slug,
          number: params.number,
        },
      });
      return {
        pullRequest,
        initialTab: query.tab ?? "overview",
        page: query.page,
      };
    },
  });

  /**
   * Legacy CI run URL `/<project>/code/:repoSlug/ci/runs/:runId` (#E231, #Q5634):
   * redirects into Settings > Pipelines > Runs so existing PR check links keep working.
   */
  codeRepoCiRun = $page({
    name: "codeRepoCiRun",
    path: "/ci/runs/:runId",
    component: () => null,
    schema: {
      params: z.object({ runId: z.text() }),
      query: z.object({ job: z.text().optional() }),
    },
    loader: async ({ params, query }): Promise<Record<string, never>> => {
      const project = this.requireCode();
      const repo = this.currentRepo();
      const base = this.router.path("projectSettingsPipelineRun", {
        params: {
          projectSlug: project.slug,
          repoSlug: repo.slug,
          runId: params.runId,
        },
      });
      throw new Redirection({
        redirect: query.job
          ? `${base}?job=${encodeURIComponent(query.job)}`
          : base,
      });
    },
  });

  /**
   * Settings > Pipelines > Pipelines (#Q5634): DB-defined CI pipelines across
   * the project's repositories.
   */
  projectSettingsPipelines = $pageProjectSettings({
    name: "projectSettingsPipelines",
    path: "/pipelines",
    head: (_props, previous) => ({
      title: `${previous?.title ?? ""} › Pipelines`,
    }),
    lazy: () =>
      import("./components/project/settings/ProjectSettingsPipelinesPage.tsx"),
    loader: async () => {
      const project = this.requireCode();
      const { repositories } = await this.repoApi.listGitRepositories({
        params: { projectId: project.id },
      });
      return { projectId: project.id, repositories };
    },
  });

  /**
   * Settings > Pipelines > Runs (#Q5634): filtered CI runs list.
   */
  projectSettingsPipelineRuns = $pageProjectSettings({
    name: "projectSettingsPipelineRuns",
    path: "/pipelines/runs",
    head: (_props, previous) => ({
      title: `${previous?.title ?? ""} › Runs`,
    }),
    lazy: () =>
      import("./components/project/settings/ProjectSettingsPipelineRunsPage.tsx"),
    loader: async () => {
      const project = this.requireCode();
      const { repositories } = await this.repoApi.listGitRepositories({
        params: { projectId: project.id },
      });
      return { projectId: project.id, repositories };
    },
  });

  /**
   * Settings > Pipelines > Runs > Run detail (#E231, #Q5634): DAG jobs & live
   * step logs (`?job=<jobId>`).
   */
  projectSettingsPipelineRun = $pageProjectSettings({
    name: "projectSettingsPipelineRun",
    path: "/pipelines/runs/:repoSlug/:runId",
    schema: {
      params: z.object({ repoSlug: z.text(), runId: z.text() }),
      query: z.object({ job: z.text().optional() }),
    },
    head: (_props, previous) => ({
      title: `${previous?.title ?? ""} › CI Run`,
    }),
    lazy: () => import("./components/project/code/ci/CodeRepoCiRunPage.tsx"),
    loader: async ({ params, query }) => {
      this.requireCode();
      return {
        repoSlug: params.repoSlug,
        runId: params.runId,
        initialJobId: query.job,
      };
    },
  });

  /**
   * Settings > Pipelines > Options (#E231, #Q5506, #Q5634): default CI machine
   * picker and project-level encrypted CI secrets.
   */
  projectSettingsPipelineOptions = $pageProjectSettings({
    name: "projectSettingsPipelineOptions",
    path: "/pipelines/options",
    head: (_props, previous) => ({
      title: `${previous?.title ?? ""} › Options`,
    }),
    lazy: () =>
      import("./components/project/settings/ProjectSettingsCiPage.tsx"),
    loader: async () => {
      this.requireCode();
      return {};
    },
  });

  /**
   * Legacy `/settings/ci` path (#Q5634): redirects to Settings > Pipelines > Options.
   */
  projectSettingsCi = $pageProjectSettings({
    name: "projectSettingsCi",
    path: "/ci",
    component: () => null,
    loader: async (): Promise<Record<string, never>> => {
      const project = this.requireCode();
      throw new Redirection({
        redirect: this.router.path("projectSettingsPipelineOptions", {
          params: { projectSlug: project.slug },
        }),
      });
    },
  });

  /**
   * The repository the `projectCodeRepo` loader read, for its children,
   * whose loaders run after it.
   */
  protected currentRepo() {
    const project = this.requireCode();
    const detail = this.alepha.store.get(currentCodeRepoAtom);
    if (!detail) throw new NotFoundError("No such repository");
    return {
      detail,
      projectId: project.id,
      projectSlug: project.slug,
      slug: detail.repository.slug,
    };
  }

  protected treeAt(repo: { projectId: number; slug: string }, at: string) {
    return this.codeApi.getCodeTree({
      params: { projectId: repo.projectId, slug: repo.slug },
      query: { at },
    });
  }
}
