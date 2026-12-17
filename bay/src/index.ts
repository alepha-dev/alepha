import { $module } from "alepha";

import { AppsBackupCommand } from "./commands/AppsBackupCommand.ts";
import { AppsCommand } from "./commands/AppsCommand.ts";
import { AppsRuntimesCommand } from "./commands/AppsRuntimesCommand.ts";
import { AppsSecretCommand } from "./commands/AppsSecretCommand.ts";
import { AppsStorageCommand } from "./commands/AppsStorageCommand.ts";
import { ConfigCommand } from "./commands/ConfigCommand.ts";
import { DocsCommand } from "./commands/DocsCommand.ts";
import { DoctorCommand } from "./commands/DoctorCommand.ts";
import { HostCommand } from "./commands/HostCommand.ts";
import { InstallCommand } from "./commands/InstallCommand.ts";
import { LifecycleCommand } from "./commands/LifecycleCommand.ts";
import { RunnersCommand } from "./commands/RunnersCommand.ts";
import { StacksCommand } from "./commands/StacksCommand.ts";
import { VersionCommand } from "./commands/VersionCommand.ts";
import { AlephaBayCore } from "./modules/AlephaBayCore.ts";
import { AlephaBayDaemon } from "./modules/AlephaBayDaemon.ts";

export { AlephaBayCore } from "./modules/AlephaBayCore.ts";
export { AlephaBayDaemon } from "./modules/AlephaBayDaemon.ts";

/**
 * The `bay` CLI module: commands, doctor checks, installer and control client,
 * without instantiating any daemon services (`BayDaemon`, `Apps`, `Backups`,
 * `Stacks`, `Runners`, `MachineLink`, `AppProxy`, `IngressSupervisor`, etc.).
 *
 * `bay start --foreground` boots a fresh nested container with
 * `AlephaServerLinksClient` + {@link AlephaBayDaemon}.
 */
export const AlephaBayCli = $module({
  name: "alepha.bay.cli",
  imports: [AlephaBayCore],
  services: [
    VersionCommand,
    DoctorCommand,
    DocsCommand,
    LifecycleCommand,
    ConfigCommand,
    InstallCommand,
    RunnersCommand,
    AppsBackupCommand,
    AppsSecretCommand,
    AppsStorageCommand,
    AppsCommand,
    AppsRuntimesCommand,
    StacksCommand,
    HostCommand,
  ],
});

/**
 * Bay, the machine agent: combined CLI and daemon modules for specs that wire
 * both in one container.
 */
export const AlephaBay = $module({
  name: "alepha.bay",
  imports: [AlephaBayCli, AlephaBayDaemon],
});
