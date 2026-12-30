import { type Infer, z } from "alepha";

/**
 * What is known of a repository's dependencies (#E270). `pending`: never
 * checked. `unreadable`: a binary or malformed lockfile or `package.json`.
 */
export const codeDependencyStateSchema = z.enum([
  "pending",
  "ok",
  "no-manifest",
  "no-lockfile",
  "unreadable",
  "too-large",
]);

export type CodeDependencyState = Infer<typeof codeDependencyStateSchema>;
