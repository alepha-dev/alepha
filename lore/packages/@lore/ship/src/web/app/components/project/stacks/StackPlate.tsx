import { TimeAgo } from "@alepha/ui";
import { PlateLayout, type PlateTab } from "@alepha/ui/shell";
import { useI18n } from "alepha/react/i18n";
import { Link } from "alepha/react/router";
import { Clock, GitCommitHorizontal, Server } from "lucide-react";
import type { ReactNode } from "react";

import type { StackEnvironmentResource } from "../../../../../api/schemas/stackEnvironmentResourceSchema.ts";
import type { StackResource } from "../../../../../api/schemas/stackResourceSchema.ts";
import StackDeployButton from "./StackDeployButton.tsx";
import StackServicesSummary from "./StackServicesSummary.tsx";
import StackSwitcher from "./StackSwitcher.tsx";
import { STACK_TABS } from "./stackTabs.ts";
import type { StackTarget } from "./stackTarget.ts";
import { useStackServices } from "./useStackServices.ts";
import { useStackVariables } from "./useStackVariables.ts";

export interface StackPlateProps {
  label: string;
  /** The open tab's route. */
  active: string;
  stacks: StackResource[];
  stack: StackResource;
  environment: StackEnvironmentResource;
  target: StackTarget;
  hasMachine: boolean;
  /** The machine's name; absent for a reader who cannot read machines. */
  machine?: string;
  /** A tab's address, of this environment unless another is named. */
  hrefOf: (route: string, stack?: string, env?: string) => string;
  children: ReactNode;
}

/**
 * The band over a stack environment's tabs (#Q6639): its name, which opens
 * the others, what is true of it on every tab (its services, its revision,
 * its machine, its last deploy), and what to do with it.
 */
const StackPlate = (props: StackPlateProps) => {
  const { tr } = useI18n();
  const { environment, stack, target, hrefOf } = props;
  const services = useStackServices(target);
  const variables = useStackVariables(target);
  const last = environment.lastDeploy;

  // Nothing beside a tab with nothing in it, nor before its list answers.
  const counts: Partial<Record<string, number>> = {
    stackServices: services.data?.services.length,
    stackVariables: variables.items?.length,
  };
  const tabs: PlateTab[] = STACK_TABS.map((tab) => ({
    key: tab.route,
    label: tr(tab.labelKey),
    count: counts[tab.route] || undefined,
    href: hrefOf(tab.route),
  }));

  return (
    <PlateLayout
      tabsVariant="pill"
      tabsTestId="stack-tabs"
      tabs={tabs}
      active={props.active}
      scroll={!STACK_TABS.find((tab) => tab.route === props.active)?.fill}
      plate={
        <div
          className="text-muted-foreground flex min-h-15 flex-wrap items-center gap-x-4 gap-y-1.5 px-4 pt-3 pb-2.5 text-sm"
          data-testid="stack-environment-page"
        >
          <h1 className="text-foreground min-w-0 text-xl font-semibold tracking-tight">
            <StackSwitcher
              stacks={props.stacks}
              environmentId={environment.id}
              label={props.label}
              hrefOf={(name, env) => hrefOf(props.active, name, env)}
            />
          </h1>
          <StackServicesSummary target={target} />
          <span
            className="inline-flex items-center gap-1.5"
            data-testid="stack-environment-revision"
          >
            <GitCommitHorizontal className="size-4" aria-hidden />
            {environment.revision
              ? tr("stacks.revision.number", {
                  args: [String(environment.revision)],
                })
              : tr("stacks.revision.none")}
          </span>
          {props.machine ? (
            <span
              className="inline-flex items-center gap-1.5"
              data-testid="stack-environment-host"
            >
              <Server className="size-3.5" aria-hidden />
              {props.machine}
            </span>
          ) : null}
          {last && (last.status === "succeeded" || last.status === "failed") ? (
            <Link
              href={hrefOf("stackDeploys")}
              className="hover:text-foreground inline-flex items-center gap-1.5"
              data-testid="stack-environment-deployed"
            >
              <Clock className="size-3.5" aria-hidden />
              {last.status === "failed" ? (
                <span className="text-danger-text">
                  {tr("stacks.environment.deployFailed")}
                </span>
              ) : (
                tr("stacks.environment.deployed")
              )}
              <TimeAgo value={last.finishedAt ?? last.createdAt} />
            </Link>
          ) : null}
          <div className="ms-auto">
            <StackDeployButton
              target={target}
              stackName={stack.name}
              revision={environment.revision}
              latestRevision={stack.latestRevision}
              hasMachine={props.hasMachine}
              settingsHref={hrefOf("stackSettings")}
              variablesHref={hrefOf("stackVariables")}
            />
          </div>
        </div>
      }
    >
      {props.children}
    </PlateLayout>
  );
};

export default StackPlate;
