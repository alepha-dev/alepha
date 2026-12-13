import { Alepha, run } from "alepha";
import { AlephaCommand } from "alepha/command";
import { AlephaServerLinksClient } from "alepha/server/links";

import { BayDaemon } from "../../src/daemon/BayDaemon.ts";
import { AlephaBay } from "../../src/index.ts";

/**
 * The real `bay` CLI, plus a stand-in for the apps proxy when FIXTURE_PORT
 * is set: an `overlap` part bound with `reusePort` that answers with its
 * process id, which is how the handoff spec tells the two Bays apart.
 */
const alepha = Alepha.create({
  env: { APP_NAME: "BAY", CLI_NAME: "bay", LOG_LEVEL: "warn" },
});
alepha.with(AlephaCommand).with(AlephaServerLinksClient).with(AlephaBay);

const port = Number(process.env.FIXTURE_PORT);
if (port) {
  let server: ReturnType<typeof Bun.serve> | undefined;
  alepha.inject(BayDaemon).register({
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
}

run(alepha);
