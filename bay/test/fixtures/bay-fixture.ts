import { Alepha, run } from "alepha";
import { AlephaCommand } from "alepha/command";

import { LifecycleCommand } from "../../src/commands/LifecycleCommand.ts";
import { BayInfo } from "../../src/core/BayInfo.ts";
import { BayDaemon } from "../../src/daemon/BayDaemon.ts";
import { AlephaBayCli } from "../../src/index.ts";
import { limitToolProbes } from "./limitToolProbes.ts";

/**
 * The real `bay` CLI, plus a stand-in for the apps proxy when FIXTURE_PORT
 * is set: an `overlap` part bound with `reusePort` that answers with its
 * process id, which is how the handoff spec tells the two Bays apart. With
 * FIXTURE_LIMIT_TOOLS, its probes leave the host's own CLIs alone. With
 * FIXTURE_VERSION it says it is that version, and with FIXTURE_CRASH_MS it
 * exits that long after it started serving.
 */
const alepha = Alepha.create({
  env: { APP_NAME: "BAY", CLI_NAME: "bay", LOG_LEVEL: "warn" },
});
alepha.with(AlephaCommand).with(AlephaBayCli);

const port = Number(process.env.FIXTURE_PORT);
const limitTools = Boolean(process.env.FIXTURE_LIMIT_TOOLS);
const version = process.env.FIXTURE_VERSION;
const crashMs = Number(process.env.FIXTURE_CRASH_MS);
if (port || limitTools || version || crashMs) {
  alepha.inject(LifecycleCommand).onDaemon = (daemonContainer) => {
    if (limitTools) limitToolProbes(daemonContainer);
    if (version) {
      (daemonContainer.inject(BayInfo) as { version: string }).version =
        version;
    }
    if (crashMs) {
      daemonContainer.events.on("configure", () => {
        daemonContainer.inject(BayDaemon).register({
          name: "fixture-crash",
          start: () => void setTimeout(() => process.exit(9), crashMs),
          stop: () => {},
        });
      });
    }
    if (!port) return;
    let server: ReturnType<typeof Bun.serve> | undefined;
    daemonContainer.events.on("configure", () => {
      daemonContainer.inject(BayDaemon).register({
        name: "fixture-proxy",
        overlap: true,
        start: () => {
          server = Bun.serve({
            port,
            reusePort: true,
            fetch: () => new Response(String(process.pid)),
          });
        },
        // Stops accepting, then lets the requests in flight finish.
        stop: () => server?.stop(),
      });
    });
  };
}

run(alepha);
