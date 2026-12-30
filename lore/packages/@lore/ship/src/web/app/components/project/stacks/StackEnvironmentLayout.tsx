import { Spinner } from "@alepha/ui";
import {
  NestedView,
  NotFound,
  useRouter,
  useRouterState,
} from "alepha/react/router";

import { stackLabel } from "./stackLabel.ts";
import StackPlate from "./StackPlate.tsx";
import { useStackEnvironment } from "./useStackEnvironment.ts";

/**
 * One stack environment (#Q2696): its plate and its tabs, which are routes,
 * `/stacks/:stack/:env/services` to `/settings`, so a tab can be linked and
 * survives a reload. The bare URL redirects to Services.
 */
const StackEnvironmentLayout = () => {
  const router = useRouter();
  const routerState = useRouterState();
  const { project, stacks, stack, environment, target, machines, loading } =
    useStackEnvironment();

  if (!project || (loading && !stack)) {
    return <Spinner />;
  }
  if (!stack || !environment || !target) {
    return <NotFound />;
  }

  const label = stackLabel(stack.name, environment.env);
  // The environment's own machine when it overrides the stack's.
  const machineId = environment.machineId ?? stack.machineId;
  const active = String(routerState.name ?? "stackServices");
  const hrefOf = (route: string, toStack = stack.name, env = environment.env) =>
    router.path(route as "stackServices", {
      params: { projectSlug: project.slug, stack: toStack, env },
    });

  return (
    <StackPlate
      label={label}
      active={active}
      stacks={stacks}
      stack={stack}
      environment={environment}
      target={target}
      hasMachine={Boolean(machineId)}
      machine={machines.find((it) => it.id === machineId)?.slug}
      hrefOf={hrefOf}
    >
      <NestedView />
    </StackPlate>
  );
};

export default StackEnvironmentLayout;
