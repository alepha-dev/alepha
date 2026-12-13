import { $module } from "alepha";

import { ConfigCommand } from "./commands/ConfigCommand.ts";
import { DoctorCommand } from "./commands/DoctorCommand.ts";
import { LifecycleCommand } from "./commands/LifecycleCommand.ts";
import { VersionCommand } from "./commands/VersionCommand.ts";
import { ConfigStore } from "./config/ConfigStore.ts";
import { StateStore } from "./config/StateStore.ts";
import { ControlClient } from "./control/ControlClient.ts";
import { ControlServer } from "./control/ControlServer.ts";
import { BayDoctor } from "./core/BayDoctor.ts";
import { BayInfo } from "./core/BayInfo.ts";
import { BayOutput } from "./core/BayOutput.ts";
import { BayPaths } from "./core/BayPaths.ts";
import { CoreDoctorChecks } from "./core/CoreDoctorChecks.ts";
import { ServiceManager } from "./core/ServiceManager.ts";
import { BayDaemon } from "./daemon/BayDaemon.ts";
import { CoreParts } from "./daemon/CoreParts.ts";
import { MachineLink } from "./link/MachineLink.ts";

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
    ServiceManager,
    BayDaemon,
    ConfigStore,
    StateStore,
    ControlClient,
    ControlServer,
    CoreParts,
    MachineLink,
    CoreDoctorChecks,
    VersionCommand,
    DoctorCommand,
    LifecycleCommand,
    ConfigCommand,
  ],
});
