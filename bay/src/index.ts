import { $module } from "alepha";

import { AppDeployer } from "./apps/AppDeployer.ts";
import { AppProxy } from "./apps/AppProxy.ts";
import { Apps } from "./apps/Apps.ts";
import { AppsDoctorChecks } from "./apps/AppsDoctorChecks.ts";
import { AppStore } from "./apps/AppStore.ts";
import { AppSupervisor } from "./apps/AppSupervisor.ts";
import { Backups } from "./backups/Backups.ts";
import { BackupsDoctorChecks } from "./backups/BackupsDoctorChecks.ts";
import { HostBackups } from "./backups/HostBackups.ts";
import { HostChangeNotifier } from "./backups/HostChangeNotifier.ts";
import { StorageMigrator } from "./backups/StorageMigrator.ts";
import { AppsCommand } from "./commands/AppsCommand.ts";
import { ConfigCommand } from "./commands/ConfigCommand.ts";
import { DocsCommand } from "./commands/DocsCommand.ts";
import { DoctorCommand } from "./commands/DoctorCommand.ts";
import { HostCommand } from "./commands/HostCommand.ts";
import { InstallCommand } from "./commands/InstallCommand.ts";
import { LifecycleCommand } from "./commands/LifecycleCommand.ts";
import { RunnersCommand } from "./commands/RunnersCommand.ts";
import { StacksCommand } from "./commands/StacksCommand.ts";
import { VersionCommand } from "./commands/VersionCommand.ts";
import { ConfigStore } from "./config/ConfigStore.ts";
import { StateStore } from "./config/StateStore.ts";
import { ControlClient } from "./control/ControlClient.ts";
import { ControlServer } from "./control/ControlServer.ts";
import { BayDocs } from "./core/BayDocs.ts";
import { BayDoctor } from "./core/BayDoctor.ts";
import { BayInfo } from "./core/BayInfo.ts";
import { BayOutput } from "./core/BayOutput.ts";
import { BayPaths } from "./core/BayPaths.ts";
import { CoreDoctorChecks } from "./core/CoreDoctorChecks.ts";
import { DoctorInventory } from "./core/DoctorInventory.ts";
import { ServiceManager } from "./core/ServiceManager.ts";
import { BayDaemon } from "./daemon/BayDaemon.ts";
import { CoreParts } from "./daemon/CoreParts.ts";
import { Ledger } from "./daemon/Ledger.ts";
import { HostCommands } from "./ingress/HostCommands.ts";
import { IngressDoctorChecks } from "./ingress/IngressDoctorChecks.ts";
import { IngressSupervisor } from "./ingress/IngressSupervisor.ts";
import { MachineInventory } from "./link/MachineInventory.ts";
import { MachineLink } from "./link/MachineLink.ts";
import { HostGauges } from "./metrics/HostGauges.ts";
import { MetricsDoctorChecks } from "./metrics/MetricsDoctorChecks.ts";
import { MetricsReporter } from "./metrics/MetricsReporter.ts";
import { UnitWatcher } from "./metrics/UnitWatcher.ts";
import { AgentRunner } from "./runners/AgentRunner.ts";
import { JobCgroups } from "./runners/JobCgroups.ts";
import { ProcessRunner } from "./runners/ProcessRunner.ts";
import { Runners } from "./runners/Runners.ts";
import { RunnersDoctorChecks } from "./runners/RunnersDoctorChecks.ts";
import { ToolProbes } from "./runners/ToolProbes.ts";
import { WorkspaceLocks } from "./runners/WorkspaceLocks.ts";
import { Workspaces } from "./runners/Workspaces.ts";
import { StackBackups } from "./stacks/StackBackups.ts";
import { StackCommands } from "./stacks/StackCommands.ts";
import { Stacks } from "./stacks/Stacks.ts";
import { BunInstaller } from "./upgrade/BunInstaller.ts";
import { Handoff } from "./upgrade/Handoff.ts";
import { InstallLayout } from "./upgrade/InstallLayout.ts";
import { Provenance } from "./upgrade/Provenance.ts";
import { Restarter } from "./upgrade/Restarter.ts";
import { ServiceFiles } from "./upgrade/ServiceFiles.ts";
import { UpgradeDoctorChecks } from "./upgrade/UpgradeDoctorChecks.ts";
import { Upgrader } from "./upgrade/Upgrader.ts";
import { VersionInstaller } from "./upgrade/VersionInstaller.ts";

/**
 * Bay, the machine agent: the CLI and the daemon in one module.
 *
 * Bay runs on Bun and ships as one bundled file, `dist/bay.js`, in the npm
 * package `@alepha/bay`. It talks to Lore through `$client<T>` over typed
 * `$action`s and one WebSocket, and imports Lore's types only: no server code
 * reaches the bundle (`scripts/build.ts` checks the metafile).
 */
export const AlephaBay = $module({
  name: "alepha.bay",
  services: [
    BayInfo,
    BayPaths,
    BayOutput,
    BayDoctor,
    BayDocs,
    ServiceManager,
    BayDaemon,
    ConfigStore,
    StateStore,
    ControlClient,
    ControlServer,
    CoreParts,
    Ledger,
    MachineLink,
    MachineInventory,
    HostGauges,
    UnitWatcher,
    MetricsReporter,
    ProcessRunner,
    WorkspaceLocks,
    Workspaces,
    ToolProbes,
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
    HostCommands,
    IngressSupervisor,
    Stacks,
    StackBackups,
    StackCommands,
    InstallLayout,
    Provenance,
    BunInstaller,
    VersionInstaller,
    ServiceFiles,
    Handoff,
    Upgrader,
    Restarter,
    CoreDoctorChecks,
    UpgradeDoctorChecks,
    MetricsDoctorChecks,
    RunnersDoctorChecks,
    AppsDoctorChecks,
    BackupsDoctorChecks,
    IngressDoctorChecks,
    DoctorInventory,
    VersionCommand,
    DoctorCommand,
    DocsCommand,
    LifecycleCommand,
    ConfigCommand,
    InstallCommand,
    RunnersCommand,
    AppsCommand,
    StacksCommand,
    HostCommand,
  ],
});
