import { $module } from "alepha";

import { AppDeployer } from "../apps/AppDeployer.ts";
import { AppProxy } from "../apps/AppProxy.ts";
import { Apps } from "../apps/Apps.ts";
import { AppStore } from "../apps/AppStore.ts";
import { AppSupervisor } from "../apps/AppSupervisor.ts";
import { Backups } from "../backups/Backups.ts";
import { HostBackups } from "../backups/HostBackups.ts";
import { HostChangeNotifier } from "../backups/HostChangeNotifier.ts";
import { StorageMigrator } from "../backups/StorageMigrator.ts";
import { ControlServer } from "../control/ControlServer.ts";
import { AlephaBayCore } from "../core/AlephaBayCore.ts";
import { DoctorInventory } from "../core/DoctorInventory.ts";
import { IngressSupervisor } from "../ingress/IngressSupervisor.ts";
import { LoreCommands } from "../link/LoreCommands.ts";
import { MachineInventory } from "../link/MachineInventory.ts";
import { MachineLink } from "../link/MachineLink.ts";
import { HostGauges } from "../metrics/HostGauges.ts";
import { MetricsReporter } from "../metrics/MetricsReporter.ts";
import { AgentRunner } from "../runners/AgentRunner.ts";
import { JobCgroups } from "../runners/JobCgroups.ts";
import { Runners } from "../runners/Runners.ts";
import { WorkspaceLocks } from "../runners/WorkspaceLocks.ts";
import { Workspaces } from "../runners/Workspaces.ts";
import { ComposeRunner } from "../stacks/ComposeRunner.ts";
import { StackBackups } from "../stacks/StackBackups.ts";
import { StackCommands } from "../stacks/StackCommands.ts";
import { Stacks } from "../stacks/Stacks.ts";
import { Handoff } from "../upgrade/Handoff.ts";
import { Restarter } from "../upgrade/Restarter.ts";
import { Upgrader } from "../upgrade/Upgrader.ts";
import { BayDaemon } from "./BayDaemon.ts";
import { CoreParts } from "./CoreParts.ts";
import { Ledger } from "./Ledger.ts";

/**
 * The Bay daemon module: booted inside a dedicated Alepha container by
 * `bay start --foreground` (`LifecycleCommand`) and daemon integration tests.
 */
export const AlephaBayDaemon = $module({
  name: "alepha.bay.daemon",
  imports: [AlephaBayCore],
  services: [
    BayDaemon,
    ControlServer,
    CoreParts,
    Ledger,
    MachineLink,
    LoreCommands,
    MachineInventory,
    HostGauges,
    MetricsReporter,
    WorkspaceLocks,
    Workspaces,
    JobCgroups,
    AgentRunner,
    Runners,
    AppStore,
    AppDeployer,
    AppSupervisor,
    HostChangeNotifier,
    Backups,
    HostBackups,
    StorageMigrator,
    Apps,
    AppProxy,
    IngressSupervisor,
    ComposeRunner,
    Stacks,
    StackBackups,
    StackCommands,
    Handoff,
    Upgrader,
    Restarter,
    DoctorInventory,
  ],
});
