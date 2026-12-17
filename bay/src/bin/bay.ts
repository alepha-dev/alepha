#!/usr/bin/env bun
import { Alepha, run } from "alepha";
import { AlephaCommand } from "alepha/command";
import { BunShellProvider, ShellProvider } from "alepha/system";

import { AlephaBayCli } from "../index.ts";

/**
 * The `bay` command.
 *
 * `AlephaCommand`, never `AlephaCli`: the latter is the whole Alepha build
 * toolchain, which has no business on a machine.
 *
 * Loads only `AlephaBayCli`: CLI commands never instantiate daemon services.
 * `bay start --foreground` boots a nested container with `AlephaBayDaemon`.
 */
const alepha = Alepha.create({
  env: {
    APP_NAME: "BAY",
    CLI_NAME: "bay",
    LOG_FORMAT: (process.env.LOG_FORMAT ?? "cli") as any,
    LOG_LEVEL: process.env.LOG_LEVEL ?? "alepha.core:warn,info",
  },
});

// Register BunShellProvider before AlephaCommand / AlephaBayCli so the real
// CLI binary always executes host commands even when spawned from a test
// harness that sets NODE_ENV=test (where AlephaSystem's optional substitution
// would otherwise pick MemoryShellProvider).
alepha.with({ provide: ShellProvider, use: BunShellProvider });
alepha.with(AlephaCommand);
alepha.with(AlephaBayCli);

run(alepha);
