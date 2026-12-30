import { useRouter, useRouterState } from "alepha/react/router";

import StackDeploysTab from "./StackDeploysTab.tsx";
import { stackLabel } from "./stackLabel.ts";
import StackServicesTab from "./StackServicesTab.tsx";
import StackSettingsTab from "./StackSettingsTab.tsx";
import StackVariablesTab from "./StackVariablesTab.tsx";
import { useStackEnvironment } from "./useStackEnvironment.ts";

/**
 * The body of one tab of a stack environment (#Q4808): every tab route
 * renders this, and the route's name says which tab it draws. Settings
 * keeps a reading measure, as an app's Settings does; the others run the
 * full width.
 */
const StackEnvironmentTab = () => {
  const router = useRouter();
  const routerState = useRouterState();
  const { project, stack, environment, target, machines } =
    useStackEnvironment();
  if (!project || !stack || !environment || !target) {
    return null;
  }

  const params = {
    projectSlug: project.slug,
    stack: stack.name,
    env: environment.env,
  };

  switch (routerState.name) {
    case "stackDeploys":
      return (
        <StackDeploysTab
          target={target}
          label={stackLabel(stack.name, environment.env)}
          applied={environment.revision}
          hasMachine={Boolean(environment.machineId ?? stack.machineId)}
        />
      );
    case "stackVariables":
      return (
        <StackVariablesTab
          target={target}
          latestRevision={stack.latestRevision}
          serviceHref={(service) =>
            router.path("stackServices", { params, query: { service } })
          }
        />
      );
    case "stackSettings":
      return (
        <div className="flex max-w-3xl flex-col gap-4 p-4">
          <StackSettingsTab
            target={target}
            stack={stack}
            environment={environment}
            machines={machines}
            projectSlug={project.slug ?? ""}
          />
        </div>
      );
    default:
      return (
        <StackServicesTab
          target={target}
          environment={environment}
          variableHref={(variable) =>
            router.path("stackVariables", {
              params,
              query: { variable },
            })
          }
        />
      );
  }
};

export default StackEnvironmentTab;
