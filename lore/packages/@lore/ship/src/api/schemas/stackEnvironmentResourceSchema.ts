import type { Infer } from "alepha";
import { z } from "alepha";

import { appInstances } from "../entities/appInstances.ts";
import { stackDeployments } from "../entities/stackDeployments.ts";
import { stackEnvironmentRoutes } from "../entities/stackEnvironmentRoutes.ts";
import { stackEnvironments } from "../entities/stackEnvironments.ts";

/**
 * One stack environment as every surface renders it: the row, its full-domain
 * routes, and the app instances that are members of it. Picked from the
 * owning schemas, so a column added to one of them cannot ride along.
 */
export const stackEnvironmentResourceSchema = stackEnvironments.schema.extend({
  routes: z.array(
    stackEnvironmentRoutes.schema.pick({ service: true, domain: true }),
  ),
  members: z.array(
    appInstances.schema.pick({ id: true, app: true, env: true }),
  ),
  /** The newest deploy, whatever became of it. Absent before the first. */
  lastDeploy: stackDeployments.schema
    .pick({
      id: true,
      revision: true,
      status: true,
      step: true,
      createdAt: true,
      finishedAt: true,
    })
    .optional(),
  /**
   * Each service of the applied revision, running or not. Absent until the
   * machine has reported this environment.
   */
  serviceStates: z
    .array(z.object({ name: z.string(), running: z.boolean() }))
    .optional(),
  /**
   * The full domains it answers on: its own routes, then what the machine
   * resolved from the file's labels.
   */
  addresses: z
    .array(
      z.object({
        domain: z.string(),
        service: z.string(),
        /** An added route travels with the next deploy, and is not served yet. */
        pending: z.boolean().optional(),
      }),
    )
    .optional(),
});

export type StackEnvironmentResource = Infer<
  typeof stackEnvironmentResourceSchema
>;
