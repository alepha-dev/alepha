import { $module } from "alepha";

import { AlephaBayCore } from "../core/AlephaBayCore.ts";
import { DaemonLauncher } from "../daemon/DaemonLauncher.ts";
import { AppsCommand } from "./AppsCommand.ts";
import { ConfigCommand } from "./ConfigCommand.ts";
import { DocsCommand } from "./DocsCommand.ts";
import { DoctorCommand } from "./DoctorCommand.ts";
import { InstallCommand } from "./InstallCommand.ts";
import { LifecycleCommand } from "./LifecycleCommand.ts";
import { RunnersCommand } from "./RunnersCommand.ts";
import { StacksCommand } from "./StacksCommand.ts";
import { VersionCommand } from "./VersionCommand.ts";

/**
 * The Bay CLI module: all `bay` commands plus shared core/doctor helpers, with
 * zero daemon services loaded until `bay start --foreground` boots
 * `AlephaBayDaemon` in its own container via `DaemonLauncher`.
 */
export const AlephaBayCli = $module({
  name: "alepha.bay.cli",
  imports: [AlephaBayCore],
  services: [
    DaemonLauncher,
    VersionCommand,
    DoctorCommand,
    DocsCommand,
    LifecycleCommand,
    ConfigCommand,
    InstallCommand,
    RunnersCommand,
    AppsCommand,
    StacksCommand,
  ],
});
