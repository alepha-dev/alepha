import type { StackDeploymentResource } from "../../../../../api/schemas/stackDeploymentResourceSchema.ts";

export interface StackDeployPlan {
  created: string[];
  changed: string[];
  removed: string[];
}

/**
 * The services a deploy created, changed and removed, as the machine reported
 * them once it applied the revision.
 */
export const stackDeployPlan = (
  deploy: Pick<StackDeploymentResource, "plan"> | undefined,
): StackDeployPlan | undefined => {
  if (!deploy?.plan) {
    return undefined;
  }
  const plan = JSON.parse(deploy.plan) as Partial<StackDeployPlan>;
  return {
    created: plan.created ?? [],
    changed: plan.changed ?? [],
    removed: plan.removed ?? [],
  };
};
