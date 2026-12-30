import { type Infer, z } from "alepha";

/**
 * A stack environment's services as the console shows them: what the applied
 * revision declares, joined with what the machine last reported. Nothing in
 * it is secret; a value the machine never reported is absent, not zero.
 */
export const stackServicesResourceSchema = z.object({
  revision: z.integer().optional(),
  /**
   * False before the first deploy: the services are then the newest
   * revision's, with no state.
   */
  deployed: z.boolean().optional(),
  reportedAt: z.string().optional(),
  stopped: z.boolean().optional(),
  services: z.array(
    z.object({
      name: z.string(),
      kind: z.enum(["app", "service"]),
      app: z.string().optional(),
      image: z.string().optional(),
      routes: z.array(z.string()),
      digest: z.string().optional(),
      state: z.string().optional(),
      running: z.boolean().optional(),
      memoryBytes: z.integer().optional(),
      restarts: z.integer().optional(),
      startedAt: z.string().optional(),
      domains: z.array(z.string()).optional(),
      /** Its named volumes, and where each is mounted. */
      mounts: z
        .array(z.object({ volume: z.string(), target: z.string() }))
        .optional(),
      /** How it backs itself up, when it declares a hook. Never its command. */
      backupKind: z.string().optional(),
      /** The `${VAR}` it interpolates, by name. */
      variables: z.array(z.string()).optional(),
      /** How many replicas an app service runs at. */
      replicaCount: z.integer().optional(),
      /** Each replica of an app service: serving or not, and its restarts. */
      replicas: z
        .array(
          z.object({
            index: z.integer(),
            healthy: z.boolean(),
            restarts: z.integer(),
          }),
        )
        .optional(),
    }),
  ),
  volumes: z.array(
    z.object({
      name: z.string(),
      /**
       * Whether a backup hook covers it; absent until the machine has
       * reported the environment, and for a volume of app services alone,
       * whose databases are backed up as an app's.
       */
      backedUp: z.boolean().optional(),
    }),
  ),
  /**
   * What the NEWEST revision interpolates, which is what the next deploy
   * needs: the applied one may ask for less.
   */
  newestVariables: z
    .array(
      z.object({
        name: z.string(),
        required: z.boolean(),
        services: z.array(z.string()),
      }),
    )
    .optional(),
});

export type StackServicesResource = Infer<typeof stackServicesResourceSchema>;
