import type { CodeDependencyGroupKey } from "./codeDependencyGroups.ts";

/**
 * The colour of each distance, as text and as a part of the bar.
 */
export const CODE_DEPENDENCY_TONES: Record<
  CodeDependencyGroupKey,
  { text: string; fill: string }
> = {
  major: { text: "text-danger-text", fill: "bg-danger-text" },
  minor: { text: "text-warning-text", fill: "bg-warning-text" },
  patch: { text: "text-primary-text", fill: "bg-primary" },
  unknown: { text: "text-muted-foreground", fill: "bg-muted-foreground" },
  same: { text: "text-muted-foreground", fill: "bg-border" },
};
