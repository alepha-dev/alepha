import { Badge } from "@alepha/ui";
import { PlateLayout } from "@alepha/ui/shell";
import { useI18n } from "alepha/react/i18n";
import {
  Link,
  NestedView,
  useRouter,
  useRouterState,
} from "alepha/react/router";
import {
  Activity,
  Boxes,
  Globe,
  LayoutDashboard,
  ListChecks,
  Settings,
  Workflow,
} from "lucide-react";
import { useMemo } from "react";

import type { I18n } from "../../services/I18n.ts";
import { useMachine } from "./useMachine.ts";

/**
 * The console for one machine, the TypeScript Bay (#Q5091): a header saying
 * which machine it is, whether it is connected and which Bay it runs, a bar
 * of tabs, and the tab under them. Each tab is its own URL, as on a host's
 * console (`BayLayout`).
 *
 * ⚠️ **This is not a permission boundary.** `getMachine` is the gate
 * (`machine:read` in this project); what a member may change is the API's
 * `can`, which the Settings and Ingress tabs read.
 */
const MachineLayout = () => {
  const { tr } = useI18n<I18n, "en">();
  const router = useRouter();
  const routerState = useRouterState();
  const { machine, project, slug } = useMachine();
  const projectSlug = project?.slug ?? "";

  const tabs = useMemo(
    () =>
      MACHINE_TABS.map((tab) => ({
        key: tab.route,
        label: tr(tab.labelKey),
        icon: tab.icon,
        href: router.path(tab.route, {
          params: { projectSlug, machineSlug: slug },
        }),
      })),
    [projectSlug, slug, router, tr],
  );

  if (!machine) {
    return null;
  }

  return (
    <PlateLayout
      tabsTestId="machine-tabs"
      tabs={tabs}
      active={routerState.name ?? "machineOverview"}
      scroll={false}
      plate={
        <div className="flex flex-col gap-2 px-4 pt-3 pb-3 md:px-6">
          <div className="flex flex-wrap items-center gap-3">
            <h1 className="text-xl font-semibold">{machine.slug}</h1>
            {machine.label && (
              <span className="text-muted-foreground text-sm">
                {machine.label}
              </span>
            )}
            <Badge variant={machine.online ? "default" : "outline"}>
              {machine.online
                ? tr("machines.state.online")
                : tr("machines.state.offline")}
            </Badge>
            {machine.version && (
              <span className="text-muted-foreground font-mono text-xs">
                {`Bay ${machine.version}`}
              </span>
            )}
            {projectSlug && (
              <Link
                href={router.path("projectSettingsMachines", {
                  params: { projectSlug },
                })}
                className="text-muted-foreground hover:text-foreground ms-auto text-sm"
              >
                {tr("machine.back")}
              </Link>
            )}
          </div>
        </div>
      }
    >
      <NestedView />
    </PlateLayout>
  );
};

/**
 * The console's tabs, in order: one route each.
 */
const MACHINE_TABS = [
  {
    route: "machineOverview",
    labelKey: "machine.tab.overview",
    icon: LayoutDashboard,
  },
  { route: "machineApps", labelKey: "machine.tab.apps", icon: Boxes },
  { route: "machineIngress", labelKey: "machine.tab.ingress", icon: Globe },
  { route: "machineMetrics", labelKey: "machine.tab.metrics", icon: Activity },
  { route: "machineRunners", labelKey: "machine.tab.runners", icon: Workflow },
  {
    route: "machineCommands",
    labelKey: "machine.tab.commands",
    icon: ListChecks,
  },
  {
    route: "machineSettings",
    labelKey: "machine.tab.settings",
    icon: Settings,
  },
] as const;

export default MachineLayout;
