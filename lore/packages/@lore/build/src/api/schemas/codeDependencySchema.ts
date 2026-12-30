import { type Infer, z } from "alepha";

import { codeDependencyUpdateSchema } from "./codeDependencyUpdateSchema.ts";

/**
 * One package a repository depends on, at one installed version (#E270).
 */
export const codeDependencySchema = z.object({
  name: z.string(),
  installed: z.string(),
  update: codeDependencyUpdateSchema,
  /**
   * Why `update` is unknown: the package comes from another registry, npm
   * has no such package, or npm did not answer yet.
   */
  unknown: z.enum(["registry", "missing", "unanswered"]).optional(),
  latest: z.string().optional(),
  /**
   * With a `major` update only: the newest release a caret on `installed`
   * accepts, whatever the manifests ask for. Any other update is in range
   * itself.
   */
  inRange: z.string().optional(),
  /**
   * When the first release newer than `installed` came out.
   */
  behindSince: z.datetime().optional(),
  /**
   * The source repository (`owner/name`) the package is published from.
   */
  repository: z.string().optional(),
  /**
   * One per manifest that asks for it.
   */
  usedIn: z.array(
    z.object({
      manifest: z.string(),
      range: z.string(),
      dev: z.boolean(),
      /**
       * What keeps the package from moving with its range.
       */
      pinnedBy: z.enum(["overrides", "resolutions", "exact"]).optional(),
    }),
  ),
});

export type CodeDependencyResource = Infer<typeof codeDependencySchema>;
