#!/usr/bin/env bun
import { Alepha, run } from "alepha";
import { AlephaCommand } from "alepha/command";
import { AlephaServerLinksClient } from "alepha/server/links";

import { AlephaBay } from "../index.ts";

/**
 * The `bay` command.
 *
 * `AlephaCommand`, never `AlephaCli`: the latter is the whole Alepha build
 * toolchain, which has no business on a machine.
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
// The client half of the links module: `$client<MachineApi>` and nothing
// that serves.
alepha.with(AlephaServerLinksClient);
alepha.with(AlephaBay);

run(alepha);
