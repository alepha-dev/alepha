import { $module } from "alepha";

import { DoctorCommand } from "./commands/DoctorCommand.ts";
import { LifecycleCommand } from "./commands/LifecycleCommand.ts";
import { VersionCommand } from "./commands/VersionCommand.ts";
import { BayDoctor } from "./core/BayDoctor.ts";
import { BayInfo } from "./core/BayInfo.ts";
import { BayOutput } from "./core/BayOutput.ts";
import { BayPaths } from "./core/BayPaths.ts";
import { CoreDoctorChecks } from "./core/CoreDoctorChecks.ts";
import { ServiceManager } from "./core/ServiceManager.ts";
import { BayDaemon } from "./daemon/BayDaemon.ts";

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
    CoreDoctorChecks,
    VersionCommand,
    DoctorCommand,
    LifecycleCommand,
  ],
});
