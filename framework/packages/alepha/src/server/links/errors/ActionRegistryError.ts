import { $error, z } from "alepha";

/**
 * The client could not fetch a remote action registry.
 */
export const ActionRegistryError = $error({
  name: "ACTION_REGISTRY_ERROR",
  schema: z.object({ host: z.string(), url: z.string() }),
  message: ({ url }) => `Could not fetch the action registry of ${url}.`,
});

export type ActionRegistryError = InstanceType<typeof ActionRegistryError>;
