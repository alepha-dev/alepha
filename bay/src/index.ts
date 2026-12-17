import { $module } from "alepha";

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
import { AlephaBayCore } from "./core/AlephaBayCore.ts";
import { AlephaBayDaemon } from "./daemon/AlephaBayDaemon.ts";

export { AlephaBayCore } from "./core/AlephaBayCore.ts";
export { AlephaBayDaemon } from "./daemon/AlephaBayDaemon.ts";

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
    AppsCommand,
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
