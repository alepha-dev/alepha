import { Badge, Button, useToast } from "@alepha/ui";
import { PlateLayout } from "@alepha/ui/shell";
import { useAction, useQueryClient } from "alepha/react";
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
  LayoutDashboard,
  ListChecks,
  Loader2,
  Settings,
  Workflow,
} from "lucide-react";
import { useMemo } from "react";

import MachineUpgradeBadges from "./MachineUpgradeBadges.tsx";
import { useMachine } from "./useMachine.ts";

/**
 * The console for one machine, the TypeScript Bay (#Q5091): a header saying
 * which machine it is, whether it is connected and which Bay it runs, a bar
 * of tabs, and the tab under them. Each tab is its own URL, as on a host's
 * console (`BayLayout`).
 *
 * ⚠️ **This is not a permission boundary.** `getMachine` is the gate
 * (`machine:read` in this project); what a member may change is the API's
 * `can`, which the Settings tab reads.
 */
const MachineLayout = () => {
  const { tr } = useI18n();
  const toaster = useToast();
  const queryClient = useQueryClient();
  const router = useRouter();
  const routerState = useRouterState();
  const {
    api,
    machine,
    project,
    refetch,
    runners,
    slug,
    activeUpgrade,
    markPendingUpgradeCancelled,
    clearPendingUpgradeCancelled,
  } = useMachine({ watchUpgrade: true });
  const projectSlug = project?.slug ?? "";

  const cancelUpgrade = useAction<[], void>(
    {
      handler: async () => {
        if (!project || !machine) return;
        markPendingUpgradeCancelled(machine.id);
        try {
          await api.upgradeMachine({
            params: { projectId: project.id, machine: machine.id },
            body: { cancel: true },
          });
        } catch (error) {
          clearPendingUpgradeCancelled(machine.id);
          throw error;
        }
        queryClient.invalidate(["project-machines", project.id]);
        await refetch();
        toaster.success(
          tr("machines.toast.upgradeCancelled", { args: [machine.slug] }),
        );
      },
    },
    [
      api,
      clearPendingUpgradeCancelled,
      machine,
      markPendingUpgradeCancelled,
      project,
      queryClient,
      refetch,
      toaster,
      tr,
    ],
  );

  const tabs = useMemo(
    () =>
      MACHINE_TABS.filter(
        (tab) => tab.route !== "machineRunners" || Boolean(runners),
      ).map((tab) => ({
        key: tab.route,
        label: tr(tab.labelKey),
        icon: tab.icon,
        href: router.path(tab.route, {
          params: { projectSlug, machineSlug: slug },
        }),
      })),
    [projectSlug, runners, slug, router, tr],
  );

  if (!machine) {
    return null;
  }

  const activeRoute = routerState.name ?? "machineOverview";

  return (
    <PlateLayout
      tabsVariant="pill"
      tabsTestId="machine-tabs"
      tabs={tabs}
      active={activeRoute}
      scroll={!SELF_SCROLLING_TABS.has(activeRoute)}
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
            <MachineUpgradeBadges machine={machine} />
            {machine.pendingUpgradeVersion && (
              <span className="inline-flex items-center gap-2">
                {!machine.pendingUpgradeAuto && (
                  <Badge
                    variant="tint"
                    tone="warning"
                    data-testid="machine-upgrade-pending"
                  >
                    {`${tr("machines.state.upgradePending")} (Bay ${machine.pendingUpgradeVersion})`}
                  </Badge>
                )}
                {machine.home && machine.can.update && (
                  <Button
                    type="button"
                    size="xs"
                    variant="outlined"
                    loading={cancelUpgrade.loading}
                    onClick={() => void cancelUpgrade.run()}
                    data-testid="machine-upgrade-cancel-header"
                  >
                    {tr("machines.action.cancelUpgrade")}
                  </Button>
                )}
              </span>
            )}
            {!machine.pendingUpgradeVersion && activeUpgrade && (
              <Badge
                variant="tint"
                tone="info"
                className="gap-1"
                data-testid="machine-upgrading"
              >
                <Loader2 className="size-3 animate-spin" aria-hidden />
                {activeUpgrade.targetVersion
                  ? `${tr("machines.state.upgrading")} (Bay ${activeUpgrade.targetVersion})`
                  : tr("machines.state.upgrading")}
              </Badge>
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
 * Tabs that own their own vertical scroll surface (a full-height `DataTable`
 * or a pinned filter bar above an `AccountPage variant="form"`). Every other
 * tab lets `PlateLayout` scroll the body so content never clips and there is
 * never a double scrollbar (#Q5657).
 */
const SELF_SCROLLING_TABS = new Set<string>([
  "machineApps",
  "machineCommands",
  "machineMetrics",
]);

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
