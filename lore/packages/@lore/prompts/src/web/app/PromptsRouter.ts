import { reportsUrlSchema } from "@lore/core/schemas";
import {
  $pageProject,
  $pageProjectSettings,
  currentProjectAtom,
  hasCapability,
  CoreRouter,
  ProjectPageSkeleton,
  ReportsTabRegistry,
  ReportsUrlQuery,
} from "@lore/core/web";
import { $inject, Alepha, z } from "alepha";
import { $page } from "alepha/react/router";
import { NotFoundError } from "alepha/server";
import { $client } from "alepha/server/links";

import type { AgentsReportsController } from "../../api/controllers/AgentsReportsController.ts";

/**
 * The pages of `@lore/prompts` (#E175), each mounted under core's project
 * layout with `$pageProject` / `$pageProjectSettings`, so no router names
 * another module's page. Each answers 404 while the project has the
 * `prompts` capability off.
 */
export class PromptsRouter {
  alepha = $inject(Alepha);
  core = $inject(CoreRouter);
  agentsReportsApi = $client<AgentsReportsController>();
  reportsUrl = $inject(ReportsUrlQuery);
  reportsTabs = $inject(ReportsTabRegistry);

  /**
   * Settings > Prompts, its Prompts tab (#Q4280): the built-ins and the
   * project's custom prompts, open to every member.
   */
  projectSettingsPrompts = $pageProjectSettings({
    name: "projectSettingsPrompts",
    path: "/prompts",
    head: (_props, previous) => ({
      title: `${previous?.title ?? ""} › Prompts`,
    }),
    lazy: () => import("./components/settings/ProjectSettingsPromptsPage.tsx"),
    loader: async () => this.gate(),
  });

  /**
   * Settings > Prompts > Jobs (#Q4281): the project's jobs, filtered by
   * prompt, status and host. Listed with `machine:read`, the read it needs.
   */
  projectSettingsPromptJobs = $pageProjectSettings({
    name: "projectSettingsPromptJobs",
    path: "/prompts/jobs",
    head: (_props, previous) => ({
      title: `${previous?.title ?? ""} › Jobs`,
    }),
    lazy: () =>
      import("./components/settings/ProjectSettingsPromptJobsPage.tsx"),
    loader: async () => this.gate(),
  });

  /**
   * Clean redirect for `/jobs/:jobId` (#E236, #Q5600): session-backed runs
   * redirect to `/<project>/sessions/:sessionRoomId` (preserving `?land=<n>`),
   * and `kind: "ci"` jobs redirect to `Code > CI > Run`.
   */
  projectJob = $pageProject({
    loading: ProjectPageSkeleton,
    name: "projectJob",
    path: "/jobs/:jobId",
    nav: { hidden: true, label: "Job" },
    schema: { params: z.object({ jobId: z.string() }) },
    head: (_props, previous) => ({
      title: `${previous?.title ?? ""} › Job`,
    }),
    lazy: () => import("./components/host-jobs/ProjectJobRedirect.tsx"),
    loader: async ({ params }) => {
      const project = this.alepha.store.get(currentProjectAtom);
      if (!project) {
        throw new NotFoundError("Project not found");
      }
      if (
        !hasCapability(project, "prompts") &&
        !hasCapability(project, "build")
      ) {
        throw new NotFoundError("Prompts is not enabled for this project");
      }
      return { jobId: params.jobId };
    },
  });

  /**
   * One prompt (#Q4326), on the detail shell a job uses: its words, and
   * beside them its args, trigger, pins and last run. Opened from Settings >
   * Prompts; every member reads it, as the list.
   */
  projectPrompt = $pageProject({
    loading: ProjectPageSkeleton,
    name: "projectPrompt",
    path: "/prompts/:name",
    nav: { hidden: true, label: "Prompt" },
    schema: { params: z.object({ name: z.string() }) },
    head: (_props, previous) => ({
      title: `${previous?.title ?? ""} › Prompt`,
    }),
    lazy: () => import("./components/ProjectPrompt.tsx"),
    loader: async ({ params }) => {
      this.gate();
      return { name: params.name };
    },
  });

  /**
   * Reports > Agents (#Q5977): what the agent jobs did.
   */
  reportsAgents = $page({
    parent: this.core.projectReports,
    name: "reportsAgents",
    prefetch: true,
    path: "/agents",
    schema: { query: reportsUrlSchema },
    lazy: () => import("./components/reports/ReportsAgents.client.tsx"),
    loader: async ({ query }) => {
      this.gate();
      const agents = await this.agentsReportsApi.getReportsAgents(
        {
          params: { id: this.alepha.store.get(currentProjectAtom)?.id ?? -1 },
          query: this.reportsUrl.toQuery(
            query,
            this.reportsTabs.honours("reportsAgents"),
          ),
        },
        this.reportsUrl.options,
      );
      const named = (values: string[]) =>
        values.map((value) => ({ value, label: value }));
      this.reportsUrl.offer({
        prompt: named(agents.options.prompt),
        machine: named(agents.options.machine),
        startedBy: named(agents.options.startedBy),
      });
      return { url: query, agents };
    },
  });

  /**
   * What every page of Prompts requires: the project, with the capability
   * on. 404, never 403, as the other modules' pages answer.
   */
  protected gate() {
    const project = this.alepha.store.get(currentProjectAtom);
    if (!project) {
      throw new NotFoundError("Project not found");
    }
    if (!hasCapability(project, "prompts")) {
      throw new NotFoundError("Prompts is not enabled for this project");
    }
    return {};
  }
}
