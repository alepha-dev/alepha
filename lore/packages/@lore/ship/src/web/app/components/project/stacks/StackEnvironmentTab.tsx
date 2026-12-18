import { useRouterState } from "alepha/react/router";

import StackBackupsTab from "./StackBackupsTab.tsx";
import StackDeploysTab from "./StackDeploysTab.tsx";
import StackRevisionsTab from "./StackRevisionsTab.tsx";
import StackRoutesTab from "./StackRoutesTab.tsx";
import StackServicesTab from "./StackServicesTab.tsx";
import StackSettingsTab from "./StackSettingsTab.tsx";
import StackVariablesTab from "./StackVariablesTab.tsx";
import StackVolumesTab from "./StackVolumesTab.tsx";
import { useStackEnvironment } from "./useStackEnvironment.ts";

/**
 * The body of one tab of a stack environment (#Q4808): every tab route
 * renders this, and the route's name says which tab it draws. Settings
 * keeps a reading measure, as an app's Settings does; the others run the
 * full width.
 */
const StackEnvironmentTab = () => {
  const routerState = useRouterState();
  const { project, stack, environment, target, machines } =
    useStackEnvironment();
  if (!project || !stack || !environment || !target) {
    return null;
  }

  switch (routerState.name) {
    case "stackDeploys":
      return (
        <div className="p-4">
          <StackDeploysTab target={target} />
        </div>
      );
    case "stackRevisions":
      return (
        <div className="p-4">
          <StackRevisionsTab target={target} env={environment.env} />
        </div>
      );
    case "stackRoutes":
      return (
        <div className="p-4">
          <StackRoutesTab target={target} environment={environment} />
        </div>
      );
    case "stackVariables":
      return (
        <div className="p-4">
          <StackVariablesTab target={target} />
        </div>
      );
    case "stackVolumes":
      return (
        <div className="p-4">
          <StackVolumesTab target={target} />
        </div>
      );
    case "stackBackups":
      return (
        <div className="p-4">
          <StackBackupsTab target={target} />
        </div>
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
        <div className="p-4">
          <StackServicesTab
            target={target}
            stackName={stack.name}
            env={environment.env}
          />
        </div>
      );
  }
};

export default StackEnvironmentTab;
