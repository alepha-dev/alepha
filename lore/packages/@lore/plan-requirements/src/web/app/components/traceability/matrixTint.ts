import type { RequirementStatus } from "../../../../api/schemas/requirementStatusSchema.ts";

/**
 * A matrix cell's colours, a status chip's own tints. Covered and what has no
 * result yet are an outline.
 */
export const MATRIX_TINT: Record<RequirementStatus, string> = {
  verified: "border-success/40 bg-success/15",
  failing: "border-danger/40 bg-danger/15",
  in_development: "border-blue-500/40 bg-blue-500/15",
  covered: "border-muted-foreground/40",
  not_covered: "border-warning/40 bg-warning/15",
  no_data: "border-muted-foreground/40",
};
