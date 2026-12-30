import type { CodeDependencyUpdate } from "../../../../../../api/schemas/codeDependencyUpdateSchema.ts";

/**
 * The colour of each distance, those of `yarn upgrade-interactive`.
 */
export const CODE_DEPENDENCY_TONES: Record<CodeDependencyUpdate, string> = {
  major: "text-danger-text",
  minor: "text-warning-text",
  patch: "text-success-text",
  unknown: "text-muted-foreground",
  same: "text-muted-foreground",
};
