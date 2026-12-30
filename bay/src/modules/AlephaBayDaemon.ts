import { $module } from "alepha";

import { AppCommands } from "../apps/AppCommands.ts";
import { AppDeployer } from "../apps/AppDeployer.ts";
import { AppLogReader } from "../apps/AppLogReader.ts";
import { AppProxy } from "../apps/AppProxy.ts";
import { Apps } from "../apps/Apps.ts";
import { AppStore } from "../apps/AppStore.ts";
import { AppSupervisor } from "../apps/AppSupervisor.ts";
import { ContainerSpecBuilder } from "../apps/ContainerSpecBuilder.ts";
import { ImagePruner } from "../apps/ImagePruner.ts";
import { ReplicaHealth } from "../apps/ReplicaHealth.ts";
import { RollbackWatchdog } from "../apps/RollbackWatchdog.ts";
import { BackupCommands } from "../backups/BackupCommands.ts";
import { BackupInventory } from "../backups/BackupInventory.ts";
import { Backups } from "../backups/Backups.ts";
import { HostBackups } from "../backups/HostBackups.ts";
import { HostChangeNotifier } from "../backups/HostChangeNotifier.ts";
import { ServiceDumpRegistry } from "../backups/ServiceDumpRegistry.ts";
import { StorageMigrator } from "../backups/StorageMigrator.ts";
import { ControlServer } from "../control/ControlServer.ts";
import { DoctorInventory } from "../core/DoctorInventory.ts";
import { BayDaemon } from "../daemon/BayDaemon.ts";
import { CoreParts } from "../daemon/CoreParts.ts";
import { Ledger } from "../daemon/Ledger.ts";
import { IngressSupervisor } from "../ingress/IngressSupervisor.ts";
import { TrustedPeers } from "../ingress/TrustedPeers.ts";
import { LoreCommands } from "../link/LoreCommands.ts";
import { MachineInventory } from "../link/MachineInventory.ts";
import { MachineLink } from "../link/MachineLink.ts";
import { HostGauges } from "../metrics/HostGauges.ts";
import { MetricsReporter } from "../metrics/MetricsReporter.ts";
import { AgentRunner } from "../runners/AgentRunner.ts";
import { GitCli } from "../runners/GitCli.ts";
import { JobCgroups } from "../runners/JobCgroups.ts";
import { JobTemps } from "../runners/JobTemps.ts";
import { Runners } from "../runners/Runners.ts";
import { WorkspaceCleaner } from "../runners/WorkspaceCleaner.ts";
import { WorkspaceLocks } from "../runners/WorkspaceLocks.ts";
import { Workspaces } from "../runners/Workspaces.ts";
import { ComposeRunner } from "../stacks/ComposeRunner.ts";
import { StackBackups } from "../stacks/StackBackups.ts";
import { StackCommands } from "../stacks/StackCommands.ts";
import { Stacks } from "../stacks/Stacks.ts";
import { StackStore } from "../stacks/StackStore.ts";
import { StackTcpSync } from "../stacks/StackTcpSync.ts";
import { AutoUpgrade } from "../upgrade/AutoUpgrade.ts";
import { Handoff } from "../upgrade/Handoff.ts";
import { Restarter } from "../upgrade/Restarter.ts";
import { UpgradeMemory } from "../upgrade/UpgradeMemory.ts";
import { Upgrader } from "../upgrade/Upgrader.ts";
import { AlephaBayCore } from "./AlephaBayCore.ts";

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
    GitCli,
    WorkspaceCleaner,
    Workspaces,
    JobCgroups,
    JobTemps,
    AgentRunner,
    Runners,
    AppStore,
    AppDeployer,
    ReplicaHealth,
    ContainerSpecBuilder,
    RollbackWatchdog,
    AppSupervisor,
    ImagePruner,
    AppLogReader,
    HostChangeNotifier,
    ServiceDumpRegistry,
    BackupInventory,
    Backups,
    HostBackups,
    BackupCommands,
    StorageMigrator,
    Apps,
    AppCommands,
    TrustedPeers,
    AppProxy,
    IngressSupervisor,
    ComposeRunner,
    StackStore,
    StackTcpSync,
    Stacks,
    StackBackups,
    StackCommands,
    Handoff,
    UpgradeMemory,
    Upgrader,
    AutoUpgrade,
    Restarter,
    DoctorInventory,
  ],
});
