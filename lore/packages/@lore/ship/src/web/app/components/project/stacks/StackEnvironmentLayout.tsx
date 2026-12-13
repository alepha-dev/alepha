import { Spinner } from "@alepha/ui";
import { PlateLayout, type PlateTab } from "@alepha/ui/shell";
import type { I18n } from "@lore/core/web";
import { useI18n } from "alepha/react/i18n";
import {
  NestedView,
  NotFound,
  useRouter,
  useRouterState,
} from "alepha/react/router";
import { Server } from "lucide-react";

import StackDeployButton from "./StackDeployButton.tsx";
import StackServicesSummary from "./StackServicesSummary.tsx";
import { STACK_TABS } from "./stackTabs.ts";
import { useStackEnvironment } from "./useStackEnvironment.ts";

/**
 * One stack environment (#Q2696), on the shell an app's page uses (#Q4808):
 * a plate naming it (the stack and environment, the revision it runs, its
 * host, the state of its services, Deploy), over a tab bar whose tabs are
 * routes, `/stacks/:stack/:env/services` to `/settings`, so a tab can be
 * linked and survives a reload. The bare URL redirects to Services.
 */
const StackEnvironmentLayout = () => {
  const { tr } = useI18n<I18n, "en">();
  const router = useRouter();
  const routerState = useRouterState();
  const { project, stack, environment, target, machines, loading } =
    useStackEnvironment();

  if (!project || (loading && !stack)) {
    return <Spinner />;
  }
  if (!stack || !environment || !target) {
    return <NotFound />;
  }

  const params = {
    projectSlug: project.slug,
    stack: stack.name,
    env: environment.env,
  };
  const tabs: PlateTab[] = STACK_TABS.map((tab) => ({
    key: tab.route,
    label: tr(tab.labelKey),
    href: router.path(tab.route, { params }),
  }));
  // The environment's own machine when it overrides the stack's.
  const machineId = environment.machineId ?? stack.machineId;
  const machine = machines.find((it) => it.id === machineId);

  return (
    <PlateLayout
      tabsTestId="stack-tabs"
      tabs={tabs}
      active={routerState.name ?? ""}
      plate={
        <div
          className="flex flex-wrap items-center gap-x-4 gap-y-1 px-4 pt-4 pb-3"
          data-testid="stack-environment-page"
        >
          {/* The pair, split as an app's is: the stack muted, the
              environment at full strength. */}
          <h1 className="text-xl font-semibold">
            <span className="text-muted-foreground font-normal">
              {stack.name} /{" "}
            </span>
            {environment.env}
          </h1>
          <span
            className="text-muted-foreground text-sm"
            data-testid="stack-environment-revision"
          >
            {environment.revision
              ? tr("stacks.environment.runs", {
                  args: [String(environment.revision)],
                })
              : tr("stacks.revision.none")}
          </span>
          {machine ? (
            <span
              className="text-muted-foreground inline-flex items-center gap-1 text-sm"
              data-testid="stack-environment-host"
            >
              <Server className="size-3.5" aria-hidden />
              {machine.slug}
            </span>
          ) : null}
          <StackServicesSummary target={target} />
          <div className="ml-auto">
            <StackDeployButton
              target={target}
              latestRevision={stack.latestRevision}
            />
          </div>
        </div>
      }
    >
      <NestedView />
    </PlateLayout>
  );
};

export default StackEnvironmentLayout;
