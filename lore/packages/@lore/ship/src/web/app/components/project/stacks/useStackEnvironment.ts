import { useRouterState } from "alepha/react/router";

import type { StackTarget } from "./stackTarget.ts";
import { useProjectStacks } from "./useProjectStacks.ts";

/**
 * The stack environment the open route names (`/stacks/:stack/:env/...`),
 * read by its layout and by each of its tabs: the stack, the environment,
 * the three ids its endpoints are addressed by, and the project's hosts.
 * One read under the hood, `["stacks", projectId]`, shared by all of them.
 */
export const useStackEnvironment = () => {
  const routerState = useRouterState();
  const { project, stacks, machines, loading } = useProjectStacks();
  const stackName = String(routerState.params.stack ?? "");
  const envName = String(routerState.params.env ?? "");

  const stack = stacks.find((s) => s.name === stackName);
  const environment = stack?.environments.find((e) => e.env === envName);
  const target: StackTarget | undefined =
    project && stack && environment
      ? {
          projectId: project.id,
          stackId: stack.id,
          environmentId: environment.id,
        }
      : undefined;

  return {
    project,
    stacks,
    stackName,
    envName,
    stack,
    environment,
    target,
    machines,
    loading,
  };
};
