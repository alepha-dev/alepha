import { type Infer, z } from "alepha";

/**
 * How far a package is behind npm (#E270). `unknown`: npm was not asked, or
 * did not say.
 */
export const codeDependencyUpdateSchema = z.enum([
  "major",
  "minor",
  "patch",
  "same",
  "unknown",
]);

export type CodeDependencyUpdate = Infer<typeof codeDependencyUpdateSchema>;
