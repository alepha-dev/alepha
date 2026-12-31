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

import type { CiPipelineController } from "../../api/controllers/CiPipelineController.ts";
import type { CodeBrowserController } from "../../api/controllers/CodeBrowserController.ts";
import { currentCodePlaceAtom } from "./atoms/currentCodePlaceAtom.ts";
import { currentCodeRepoAtom } from "./atoms/currentCodeRepoAtom.ts";
import {
  codeHref,
  decodeCodePath,
} from "./components/project/code/codeHref.ts";
import {
  CODE_COMMITS_PAGE,
  codeCommitsQuerySchema,
} from "./components/project/code/commits/codeCommitsQuery.ts";

/**
 * Build's pages (#E167, #E219, #Q5694): the code browser for the project's
 * single Lore Git repository under `/<project>/code`. Quality stays in
 * `@lore/core` (`QualityRouter`).
 */
export class BuildRouter {
  alepha = $inject(Alepha);
  router = $inject(ReactRouter);
  codeApi = $client<CodeBrowserController>();
  pipelineApi = $client<CiPipelineController>();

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
   * The project, or a 404 for who may not define its pipelines: the pages that
   * write one ask for `code:admin`, as their API does.
   */
  protected requireCodeAdmin() {
    const project = this.requireCode();
    if (!canInProject(project, "code:admin")) {
      throw new NotFoundError("Pipelines are managed by administrators");
    }
    return project;
  }

  /**
   * The project's repository shell, `/<project>/code`: a plate over the tabs
   * #E167's pages mount under (#Q5694).
   */
  projectCode = $pageProject({
    name: "projectCode",
    path: "/code",
    children: () => [
      this.codeRepoHome,
      this.codeRepoTree,
      this.codeRepoBlob,
      this.codeRepoCommits,
      this.codeRepoCommit,
      this.codeRepoBranches,
      this.codeRepoTags,
      this.codeRepoDependencies,
      this.codeRepoCompare,
      this.codeRepoBlame,
      this.codeRepoCiRun,
    ],
    head: (_props, previous) => ({
      title: `${previous?.title ?? ""} › Code`,
    }),
    lazy: () => import("./components/project/code/CodeRepoLayout.tsx"),
    loader: async () => {
      const project = this.requireCode();
      const detail = await this.codeApi.getGitRepository({
        params: { projectId: project.id },
      });
      this.alepha.store.set(currentCodeRepoAtom, detail);
      return {};
    },
    onLeave: () => {
      this.alepha.store.set(currentCodeRepoAtom, undefined);
      this.alepha.store.set(currentCodePlaceAtom, undefined);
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
      return { tree: await this.openTree(repo, "") };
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
      tree: await this.openTree(
        this.currentRepo(),
        decodeCodePath(params["*"]),
      ),
    }),
  });

  /**
   * A file at a revision, `/blob/<revision>/<path>` (#Q4134), `?blame=true`
   * with who wrote each line. A folder reached by a `blob` URL (a README's
   * relative link to one) goes to its tree instead.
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
        const file = await this.codeApi.getCodeFile({
          params: { projectId: repo.projectId },
          query: { at },
        });
        this.alepha.store.set(currentCodePlaceAtom, {
          kind: "blob",
          revision: file.revision,
          path: file.path,
        });
        return { file };
      } catch (error) {
        if (!isHttpError(error, 404)) throw error;
        const tree = await this.treeAt(repo, at).catch(() => undefined);
        if (!tree) throw error;
        throw new Redirection({
          redirect: codeHref(
            "tree",
            repo.projectSlug,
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
      query: codeCommitsQuerySchema,
    },
    head: (_props, previous) => ({
      title: `${previous?.title ?? ""} › Commits`,
    }),
    lazy: () => import("./components/project/code/CodeCommitsPage.tsx"),
    loader: async ({ params, query }) => {
      const repo = this.currentRepo();
      return {
        log: await this.codeApi.getCodeLog({
          params: { projectId: repo.projectId },
          query: {
            at: decodeCodePath(params["*"]),
            limit: CODE_COMMITS_PAGE,
            by: query.by,
            type: query.type,
          },
        }),
        by: query.by,
        type: query.type,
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
    },
    head: (_props, previous) => ({
      title: `${previous?.title ?? ""} › Commit`,
    }),
    lazy: () => import("./components/project/code/CodeCommitPage.tsx"),
    loader: async ({ params }) => {
      const repo = this.currentRepo();
      const ids = { projectId: repo.projectId };
      const commit = await this.codeApi.getCodeCommit({
        params: { ...ids, sha: params.sha },
      });
      return {
        commit,
        ...(await this.openDiff(ids.projectId, commit.parents[0], commit.sha)),
      };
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
   * What the repository depends on, and how far behind npm it is (#Q6634).
   */
  codeRepoDependencies = $page({
    name: "codeRepoDependencies",
    path: "/dependencies",
    head: (_props, previous) => ({
      title: `${previous?.title ?? ""} › Dependencies`,
    }),
    lazy: () => import("./components/project/code/CodeDependenciesPage.tsx"),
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
    },
    head: (_props, previous) => ({
      title: `${previous?.title ?? ""} › Compare`,
    }),
    lazy: () => import("./components/project/code/CodeComparePage.tsx"),
    loader: async ({ params }) => {
      const repo = this.currentRepo();
      const [base = "", head = ""] = decodeCodePath(params["*"]).split("...");
      if (!base || !head)
        throw new NotFoundError("Compare two revisions: <base>...<head>");
      const ids = { projectId: repo.projectId };
      const compare = await this.codeApi.getCodeCompare({
        params: ids,
        query: { base, head },
      });
      return {
        compare,
        ...(compare.mergeBase
          ? await this.openDiff(
              ids.projectId,
              compare.mergeBase,
              compare.head.sha,
            )
          : {}),
      };
    },
  });

  /**
   * A file's blame, `/blame/<revision>/<path>` (#Q4138): the file itself,
   * with its blame open, since #E257. The address stays for the links that
   * already name it.
   */
  codeRepoBlame = $page({
    name: "codeRepoBlame",
    path: "/blame/*",
    component: () => null,
    schema: {
      params: z.object({ "*": z.text({ maxLength: 4096 }).optional() }),
    },
    loader: ({ params }): Record<string, never> => {
      const repo = this.currentRepo();
      throw new Redirection({
        redirect: `${codeHref(
          "blob",
          repo.projectSlug,
          decodeCodePath(params["*"]),
        )}?blame=true`,
      });
    },
  });

  /**
   * Legacy CI run URL `/<project>/code/ci/runs/:runId` (#E231, #Q5634, #Q5694):
   * redirects into Settings > Pipelines > Runs.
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
      const base = this.router.path("projectSettingsPipelineRun", {
        params: {
          projectSlug: project.slug,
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
   * Settings > Pipelines > Pipelines (#Q5634): DB-defined CI pipelines for the
   * project's repository.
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
      return { projectId: project.id };
    },
  });

  /**
   * Settings > Pipelines > New (#Q6129). A pipeline has no page of its own at
   * `/pipelines/<slug>`: its slug could be `new`, `runs` or `options`.
   */
  projectSettingsPipelineCreate = $pageProjectSettings({
    name: "projectSettingsPipelineCreate",
    path: "/pipelines/new",
    head: (_props, previous) => ({
      title: `${previous?.title ?? ""} › New pipeline`,
    }),
    lazy: () =>
      import("./components/project/settings/ProjectSettingsPipelineEditorPage.tsx"),
    loader: async () => {
      const project = this.requireCodeAdmin();
      return { projectId: project.id };
    },
  });

  /**
   * Settings > Pipelines > Edit (#Q6129).
   */
  projectSettingsPipelineEdit = $pageProjectSettings({
    name: "projectSettingsPipelineEdit",
    path: "/pipelines/edit/:pipelineSlug",
    schema: { params: z.object({ pipelineSlug: z.text() }) },
    head: (_props, previous) => ({
      title: `${previous?.title ?? ""} › Edit pipeline`,
    }),
    lazy: () =>
      import("./components/project/settings/ProjectSettingsPipelineEditorPage.tsx"),
    loader: async ({ params }) => {
      const project = this.requireCodeAdmin();
      const pipeline = await this.pipelineApi.getCiPipeline({
        params: { projectId: project.id, pipelineSlug: params.pipelineSlug },
      });
      return { projectId: project.id, pipeline };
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
      return { projectId: project.id };
    },
  });

  /**
   * Settings > Pipelines > Runs > Run detail (#E231, #Q5634, #Q5694): DAG jobs
   * & live step logs (`?job=<jobId>`).
   */
  projectSettingsPipelineRun = $pageProjectSettings({
    name: "projectSettingsPipelineRun",
    path: "/pipelines/runs/:runId",
    schema: {
      params: z.object({ runId: z.text() }),
      query: z.object({ job: z.text().optional() }),
    },
    head: (_props, previous) => ({
      title: `${previous?.title ?? ""} › CI Run`,
    }),
    lazy: () => import("./components/project/code/ci/CodeRepoCiRunPage.tsx"),
    loader: async ({ params, query }) => {
      this.requireCode();
      return {
        runId: params.runId,
        initialJobId: query.job,
      };
    },
  });

  /**
   * Settings > Pipelines > Options (#E231, #Q5506, #Q5634): project-level
   * encrypted CI secrets (the default CI machine went with #Q6753).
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
   * The repository the `projectCode` loader read, for its children, whose
   * loaders run after it.
   */
  protected currentRepo() {
    const project = this.requireCode();
    const detail = this.alepha.store.get(currentCodeRepoAtom);
    if (!detail) throw new NotFoundError("No such repository");
    return {
      detail,
      projectId: project.id,
      projectSlug: project.slug,
    };
  }

  /**
   * The folder a Files page shows, which the tree beside it follows.
   */
  protected async openTree(repo: { projectId: number }, at: string) {
    const tree = await this.treeAt(repo, at);
    this.alepha.store.set(currentCodePlaceAtom, {
      kind: "tree",
      revision: tree.revision,
      path: tree.path,
    });
    return tree;
  }

  /**
   * A diff's first files with their hunks, and every file it changes with
   * its totals. The diff reads without the totals.
   */
  protected async openDiff(
    projectId: number,
    from: string | undefined,
    to: string,
  ) {
    const params = { projectId };
    const query = { from, to };
    const [diff, stat] = await Promise.all([
      this.codeApi.getCodeDiff({ params, query }),
      this.codeApi.getCodeDiffStat({ params, query }).catch(() => undefined),
    ]);
    return { diff, stat };
  }

  protected treeAt(repo: { projectId: number }, at: string) {
    return this.codeApi.getCodeTree({
      params: { projectId: repo.projectId },
      query: { at },
    });
  }
}
