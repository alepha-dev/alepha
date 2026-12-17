import { $hook, $inject, Alepha, run } from "alepha";
import { AlephaCommand } from "alepha/command";

import { AlephaBayCli } from "../../src/commands/AlephaBayCli.ts";
import { BayDaemon } from "../../src/daemon/BayDaemon.ts";
import { DaemonLauncher } from "../../src/daemon/DaemonLauncher.ts";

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
  class FixtureProxy {
    protected readonly daemon = $inject(BayDaemon);
    protected server?: ReturnType<typeof Bun.serve>;

    protected readonly configure = $hook({
      on: "configure",
      handler: () => {
        this.daemon.register({
          name: "fixture-proxy",
          overlap: true,
          start: () => {
            this.server = Bun.serve({
              port,
              reusePort: true,
              fetch: () => new Response(String(process.pid)),
            });
          },
          // Stops accepting, then lets the requests in flight finish.
          stop: () => this.server?.stop(),
        });
      },
    });
  }

  alepha.inject(DaemonLauncher).configure = (daemonAlepha) => {
    daemonAlepha.with(FixtureProxy);
  };
}

run(alepha);
