import { $module } from "alepha";
import { BunShellProvider, ShellProvider } from "alepha/system";

import { AppsDoctorChecks } from "../apps/AppsDoctorChecks.ts";
import { BackupsDoctorChecks } from "../backups/BackupsDoctorChecks.ts";
import { BackupTargetProvider } from "../backups/BackupTargetProvider.ts";
import { ConfigStore } from "../config/ConfigStore.ts";
import { StateStore } from "../config/StateStore.ts";
import { ControlClient } from "../control/ControlClient.ts";
import { HostCommands } from "../ingress/HostCommands.ts";
import { IngressDoctorChecks } from "../ingress/IngressDoctorChecks.ts";
import { MetricsDoctorChecks } from "../metrics/MetricsDoctorChecks.ts";
import { UnitWatcher } from "../metrics/UnitWatcher.ts";
import { ProcessRunner } from "../runners/ProcessRunner.ts";
import { RunnersDoctorChecks } from "../runners/RunnersDoctorChecks.ts";
import { ToolProbes } from "../runners/ToolProbes.ts";
import { BunInstaller } from "../upgrade/BunInstaller.ts";
import { InstallLayout } from "../upgrade/InstallLayout.ts";
import { Provenance } from "../upgrade/Provenance.ts";
import { ServiceFiles } from "../upgrade/ServiceFiles.ts";
import { UpgradeDoctorChecks } from "../upgrade/UpgradeDoctorChecks.ts";
import { VersionInstaller } from "../upgrade/VersionInstaller.ts";
import { AtomicFileWriter } from "./AtomicFileWriter.ts";
import { BayDocs } from "./BayDocs.ts";
import { BayDoctor } from "./BayDoctor.ts";
import { BayInfo } from "./BayInfo.ts";
import { BayOutput } from "./BayOutput.ts";
import { BayPaths } from "./BayPaths.ts";
import { CoreDoctorChecks } from "./CoreDoctorChecks.ts";
import { ServiceManager } from "./ServiceManager.ts";

/**
 * Shared Bay services used by both the CLI (`AlephaBayCli`) and the daemon
 * (`AlephaBayDaemon`): paths, info, config/state stores, control client,
 * installer helpers, and doctor checks.
 */
export const AlephaBayCore = $module({
  name: "alepha.bay.core",
  services: [
    AtomicFileWriter,
    BayInfo,
    BayPaths,
    BayOutput,
    BayDoctor,
    BayDocs,
    ServiceManager,
    ConfigStore,
    StateStore,
    ControlClient,
    HostCommands,
    UnitWatcher,
    ProcessRunner,
    ToolProbes,
    BackupTargetProvider,
    InstallLayout,
    Provenance,
    BunInstaller,
    VersionInstaller,
    ServiceFiles,
    CoreDoctorChecks,
    UpgradeDoctorChecks,
    MetricsDoctorChecks,
    RunnersDoctorChecks,
    AppsDoctorChecks,
    BackupsDoctorChecks,
    IngressDoctorChecks,
  ],
  register: (alepha) =>
    alepha.with({
      optional: true,
      provide: ShellProvider,
      use: BunShellProvider,
    }),
});
