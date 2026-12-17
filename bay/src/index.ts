import { $module } from "alepha";

import { AlephaBayCli } from "./commands/AlephaBayCli.ts";
import { AlephaBayCore } from "./core/AlephaBayCore.ts";
import { AlephaBayDaemon } from "./daemon/AlephaBayDaemon.ts";

export { AlephaBayCli, AlephaBayCore, AlephaBayDaemon };

/**
 * Bay, the machine agent: the CLI and the daemon composed together.
 *
 * Bay runs on Bun and ships as one bundled file, `dist/bay.js`, in the npm
 * package `@alepha/bay`. The `bay` binary loads only `AlephaBayCli`, and
 * `bay start --foreground` boots `AlephaBayDaemon` in a nested container.
 * It talks to Lore through `$client<T>` over typed `$action`s and one
 * WebSocket, and imports Lore's types only: no server code reaches the bundle
 * (`scripts/build.ts` checks the metafile).
 */
export const AlephaBay = $module({
  name: "alepha.bay",
  imports: [AlephaBayCli, AlephaBayDaemon],
});
