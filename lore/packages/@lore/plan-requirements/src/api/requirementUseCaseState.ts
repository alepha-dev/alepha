import type { RequirementUseCaseState } from "./schemas/requirementRowSchema.ts";
import type { UseCaseRunState } from "./schemas/useCaseRunStateSchema.ts";

/**
 * A requirement against one of its use cases (#E153, #Q3774), from the latest
 * results of the criteria of that use case verifying it. A failure is in
 * development while the use case's quests are; a pass is stale when the use
 * case's run is.
 */
export const requirementUseCaseState = (
  results: Array<"passed" | "failed" | "not_run" | undefined>,
  useCase: { state: UseCaseRunState; stale: boolean },
): RequirementUseCaseState => {
  if (results.includes("failed")) {
    return useCase.state === "in_development" ? "in_development" : "failing";
  }
  if (results.every((it) => it === "passed")) {
    return useCase.stale ? "stale" : "verified";
  }
  return "never_run";
};
