import { $ownsProject } from "@lore/core/api";
import { $inject, z } from "alepha";
import { $action } from "alepha/server";

import { ciSecretNameSchema } from "../schemas/ciSecretNameSchema.ts";
import { ciSecretSetSchema } from "../schemas/ciSecretSetSchema.ts";
import { ciSecretSummarySchema } from "../schemas/ciSecretSummarySchema.ts";
import { CiSecretService } from "../services/CiSecretService.ts";

/**
 * REST CRUD endpoints for encrypted project CI secrets (#E231, #Q5506).
 * Gated on `ci:secrets` (`OWNER_TODAY`, CLI-only in `LoreOAuthScopes`),
 * write-only for values, and refused under all `ak_lorejob_*` job keys.
 */
export class CiSecretController {
  protected readonly secrets = $inject(CiSecretService);

  protected secretGate = (action: string) =>
    $ownsProject({
      param: "projectId",
      requires: "ci:secrets",
      capability: { key: "build", action },
    });

  listCiSecrets = $action({
    use: [this.secretGate("list CI secrets")],
    method: "GET",
    path: "/projects/:projectId/ci/secrets",
    description: "List project CI secret names and protection metadata.",
    schema: {
      params: z.object({ projectId: z.integer() }),
      response: z.object({ secrets: z.array(ciSecretSummarySchema) }),
    },
    handler: async ({ params, user }) => ({
      secrets: await this.secrets.list(params.projectId, user),
    }),
  });

  setCiSecret = $action({
    use: [this.secretGate("set a CI secret")],
    method: "PUT",
    path: "/projects/:projectId/ci/secrets/:name",
    description: "Create or rotate an encrypted project CI secret.",
    schema: {
      params: z.object({
        projectId: z.integer(),
        name: ciSecretNameSchema,
      }),
      body: ciSecretSetSchema,
      response: ciSecretSummarySchema,
    },
    handler: async ({ params, body, user }) =>
      this.secrets.set(params.projectId, params.name, body, user),
  });

  deleteCiSecret = $action({
    use: [this.secretGate("delete a CI secret")],
    method: "DELETE",
    path: "/projects/:projectId/ci/secrets/:name",
    description: "Delete an encrypted project CI secret.",
    schema: {
      params: z.object({
        projectId: z.integer(),
        name: ciSecretNameSchema,
      }),
      response: z.object({ ok: z.boolean() }),
    },
    handler: async ({ params, user }) => {
      await this.secrets.delete(params.projectId, params.name, user);
      return { ok: true };
    },
  });
}
