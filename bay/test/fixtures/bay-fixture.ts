import { Alepha, run } from "alepha";
import { AlephaCommand } from "alepha/command";

import { LifecycleCommand } from "../../src/commands/LifecycleCommand.ts";
import { BayDaemon } from "../../src/daemon/BayDaemon.ts";
import { AlephaBayCli } from "../../src/index.ts";

/**
 * The real `bay` CLI, plus a stand-in for the apps proxy when FIXTURE_PORT
 * is set: an `overlap` part bound with `reusePort` that answers with its
 * process id, which is how the handoff spec tells the two Bays apart.
 */
const alepha = Alepha.create({
  env: { APP_NAME: "BAY", CLI_NAME: "bay", LOG_LEVEL: "warn" },
});
alepha.with(AlephaCommand).with(AlephaBayCli);

const port = Number(process.env.FIXTURE_PORT);
if (port) {
  alepha.inject(LifecycleCommand).onDaemon = (daemonContainer) => {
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
