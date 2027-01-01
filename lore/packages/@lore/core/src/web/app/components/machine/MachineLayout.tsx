import { Badge, Button, useToast } from "@alepha/ui";
import { PlateLayout } from "@alepha/ui/shell";
import { useAction, useQueryClient } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { NestedView, useRouter, useRouterState } from "alepha/react/router";
import {
  Activity,
  Boxes,
  LayoutDashboard,
  ListChecks,
  Loader2,
  Settings,
  Wifi,
  WifiOff,
  Workflow,
} from "lucide-react";
import { useMemo } from "react";

import MachineUpgradeBadges from "./MachineUpgradeBadges.tsx";
import { useMachine } from "./useMachine.ts";

/**
 * The console for one machine, the TypeScript Bay (#Q5091): a bar of tabs
 * ending on whether the machine is connected, which Bay it runs and the
 * upgrade under way (#Q6821), and the tab under it. Each tab is its own URL.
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
  const StatusIcon = machine.online ? Wifi : WifiOff;

  return (
    <PlateLayout
      tabsTestId="machine-tabs"
      tabs={tabs}
      active={activeRoute}
      scroll={!SELF_SCROLLING_TABS.has(activeRoute)}
      // The breadcrumb names the machine, so the page draws no title band.
      title={machine.slug}
      tabsActions={
        <div
          className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-xs"
          data-testid="machine-facts"
        >
          <Badge
            variant="tint"
            tone={machine.online ? "success" : "warning"}
            data-testid="machine-status"
          >
            <StatusIcon className="size-3" aria-hidden />
            {machine.online
              ? tr("machines.state.online")
              : tr("machines.state.offline")}
          </Badge>
          {machine.version && (
            <span
              className="text-muted-foreground font-mono"
              data-testid="machine-version"
            >
              {machine.version}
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
                  {`${tr("machines.state.upgradePending")} (${machine.pendingUpgradeVersion})`}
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
                ? `${tr("machines.state.upgrading")} (${activeUpgrade.targetVersion})`
                : tr("machines.state.upgrading")}
            </Badge>
          )}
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
