#!/usr/bin/env bun
import { Alepha, run } from "alepha";
import { AlephaCommand } from "alepha/command";

import { AlephaBayCli } from "../commands/AlephaBayCli.ts";

/**
 * The `bay` command.
 *
 * `AlephaCommand`, never `AlephaCli`: the latter is the whole Alepha build
 * toolchain, which has no business on a machine. Only `AlephaBayCli` is loaded
 * here; `bay start --foreground` boots `AlephaServerLinksClient` and
 * `AlephaBayDaemon` inside a fresh nested container via `DaemonLauncher`.
 */
const alepha = Alepha.create({
  env: {
    APP_NAME: "BAY",
    CLI_NAME: "bay",
    LOG_FORMAT: (process.env.LOG_FORMAT ?? "cli") as any,
    LOG_LEVEL: process.env.LOG_LEVEL ?? "alepha.core:warn,info",
  },
});

alepha.with(AlephaCommand);
alepha.with(AlephaBayCli);

run(alepha);
