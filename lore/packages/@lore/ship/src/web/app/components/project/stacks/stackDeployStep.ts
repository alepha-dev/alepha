import type { StackDeploymentResource } from "../../../../../api/schemas/stackDeploymentResourceSchema.ts";

/**
 * The words for where a deploy in flight is, spelled out so that every key is
 * one the i18n check can see. A step this page does not know, sent by a newer
 * Bay, reads as running.
 */
export const stackDeployStepKey = (
  deployment: Pick<StackDeploymentResource, "status" | "step">,
) => {
  if (deployment.status === "queued") {
    return "stacks.deploys.status.queued";
  }
  switch (deployment.step) {
    case "downloading":
      return "stacks.deploys.step.downloading";
    case "verifying":
      return "stacks.deploys.step.verifying";
    case "deploying":
      return "stacks.deploys.step.deploying";
    default:
      return "stacks.deploys.status.running";
  }
};
