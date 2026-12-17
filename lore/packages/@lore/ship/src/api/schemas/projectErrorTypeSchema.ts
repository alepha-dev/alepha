import { type Infer, z } from "alepha";

/**
 * What an error group is, for the inbox's filter: a `crash` (a failure), or
 * a `violation` of a runtime rule (a slow statement, a query run in a loop),
 * which an app reports the way it reports an error and Lore marks with the
 * row's `violation`.
 */
export const projectErrorTypeSchema = z
  .enum(["crash", "violation"])
  .meta({ mode: "text" });

export type ProjectErrorType = Infer<typeof projectErrorTypeSchema>;
