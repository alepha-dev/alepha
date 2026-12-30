import { type Infer, z } from "alepha";

/**
 * The releases a repository's package is behind by (#E270), newest first.
 */
export const codeDependencyReleasesSchema = z.object({
  releases: z.array(z.object({ version: z.string(), at: z.datetime() })),
  /**
   * How many there are, past the ones listed.
   */
  total: z.integer(),
  /**
   * When the installed version came out.
   */
  installedAt: z.datetime().optional(),
});

export type CodeDependencyReleases = Infer<typeof codeDependencyReleasesSchema>;
