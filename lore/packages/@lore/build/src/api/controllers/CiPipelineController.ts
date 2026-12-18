import { $ownsProject } from "@lore/core/api";
import { $inject, z } from "alepha";
import { $action } from "alepha/server";

import { ciPipelineCreateSchema } from "../schemas/ciPipelineCreateSchema.ts";
import { ciPipelinePresetSchema } from "../schemas/ciPipelinePresetSchema.ts";
import { ciPipelineSchema } from "../schemas/ciPipelineSchema.ts";
import { ciPipelineSlugSchema } from "../schemas/ciPipelineSlugSchema.ts";
import { ciPipelineUpdateSchema } from "../schemas/ciPipelineUpdateSchema.ts";
import { gitRepositorySlugSchema } from "../schemas/gitRepositorySlugSchema.ts";
import { CiPipelineService } from "../services/CiPipelineService.ts";

/**
 * REST CRUD endpoints for DB-defined Lore CI pipelines (#E231, #Q5506).
 * Reads require `code:read`; mutations require `code:admin` and are refused
 * under `ak_lorejob_*` job keys.
 */
export class CiPipelineController {
  protected readonly pipelines = $inject(CiPipelineService);

  protected readGate = () =>
    $ownsProject({
      param: "projectId",
      requires: "code:read",
      capability: { key: "build", action: "read CI pipelines" },
    });

  protected adminGate = (action: string) =>
    $ownsProject({
      param: "projectId",
      requires: "code:admin",
      capability: { key: "build", action },
    });

  listCiPipelinePresets = $action({
    use: [this.readGate()],
    method: "GET",
    path: "/projects/:projectId/code/ci/presets",
    description: "Starter CI pipeline presets for Lore Git repositories.",
    schema: {
      params: z.object({ projectId: z.integer() }),
      response: z.object({ presets: z.array(ciPipelinePresetSchema) }),
    },
    handler: async () => ({
      presets: this.pipelines.presets(),
    }),
  });

  listCiPipelines = $action({
    use: [this.readGate()],
    method: "GET",
    path: "/projects/:projectId/code/repos/:slug/ci/pipelines",
    description: "List DB-defined CI pipelines for a Lore Git repository.",
    schema: {
      params: z.object({
        projectId: z.integer(),
        slug: gitRepositorySlugSchema,
      }),
      response: z.object({ pipelines: z.array(ciPipelineSchema) }),
    },
    handler: async ({ params }) => ({
      pipelines: await this.pipelines.list(params.projectId, params.slug),
    }),
  });

  getCiPipeline = $action({
    use: [this.readGate()],
    method: "GET",
    path: "/projects/:projectId/code/repos/:slug/ci/pipelines/:pipelineSlug",
    description: "Get one DB-defined CI pipeline by slug.",
    schema: {
      params: z.object({
        projectId: z.integer(),
        slug: gitRepositorySlugSchema,
        pipelineSlug: ciPipelineSlugSchema,
      }),
      response: ciPipelineSchema,
    },
    handler: async ({ params }) =>
      this.pipelines.get(params.projectId, params.slug, params.pipelineSlug),
  });

  createCiPipeline = $action({
    use: [this.adminGate("create a CI pipeline")],
    method: "POST",
    path: "/projects/:projectId/code/repos/:slug/ci/pipelines",
    description: "Create a DB-defined CI pipeline in a Lore Git repository.",
    schema: {
      params: z.object({
        projectId: z.integer(),
        slug: gitRepositorySlugSchema,
      }),
      body: ciPipelineCreateSchema,
      response: ciPipelineSchema,
    },
    handler: async ({ params, body, user }) =>
      this.pipelines.create(params.projectId, params.slug, body, user),
  });

  updateCiPipeline = $action({
    use: [this.adminGate("update a CI pipeline")],
    method: "PATCH",
    path: "/projects/:projectId/code/repos/:slug/ci/pipelines/:pipelineSlug",
    description: "Update a DB-defined CI pipeline.",
    schema: {
      params: z.object({
        projectId: z.integer(),
        slug: gitRepositorySlugSchema,
        pipelineSlug: ciPipelineSlugSchema,
      }),
      body: ciPipelineUpdateSchema,
      response: ciPipelineSchema,
    },
    handler: async ({ params, body, user }) =>
      this.pipelines.update(
        params.projectId,
        params.slug,
        params.pipelineSlug,
        body,
        user,
      ),
  });

  deleteCiPipeline = $action({
    use: [this.adminGate("delete a CI pipeline")],
    method: "DELETE",
    path: "/projects/:projectId/code/repos/:slug/ci/pipelines/:pipelineSlug",
    description: "Delete a DB-defined CI pipeline.",
    schema: {
      params: z.object({
        projectId: z.integer(),
        slug: gitRepositorySlugSchema,
        pipelineSlug: ciPipelineSlugSchema,
      }),
      response: z.object({ ok: z.boolean() }),
    },
    handler: async ({ params, user }) => {
      await this.pipelines.delete(
        params.projectId,
        params.slug,
        params.pipelineSlug,
        user,
      );
      return { ok: true };
    },
  });
}
