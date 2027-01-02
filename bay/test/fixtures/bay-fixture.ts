import { Alepha, run } from "alepha";
import { AlephaCommand } from "alepha/command";

import { AppProxy } from "../../src/apps/AppProxy.ts";
import { LifecycleCommand } from "../../src/commands/LifecycleCommand.ts";
import { StateStore } from "../../src/config/StateStore.ts";
import { BayInfo } from "../../src/core/BayInfo.ts";
import { BayDaemon } from "../../src/daemon/BayDaemon.ts";
import { AlephaBayCli } from "../../src/index.ts";
import { StackTcpSync } from "../../src/stacks/StackTcpSync.ts";
import { limitToolProbes } from "./limitToolProbes.ts";

/**
 * The real `bay` CLI. With FIXTURE_PID_PROXY its apps proxy, listening and
 * stopping as it does, answers every request with its process id, which is
 * how the handoff spec tells the two Bays apart. With FIXTURE_BUSY_STOP_MS
 * it is busy that long right before it closes the stacks' TCP ports, so any
 * connection still coming to it is in the queue when it does. With
 * FIXTURE_LIMIT_TOOLS, its probes leave the host's own CLIs alone. With
 * FIXTURE_VERSION it says it is that version, and with FIXTURE_CRASH_MS it
 * exits that long after it started serving. With FIXTURE_STATE_FULL no write
 * of its state.json succeeds, as on a full disk: `always`, or only in a Bay
 * started by a handoff (`successor`).
 */
const alepha = Alepha.create({
  env: { APP_NAME: "BAY", CLI_NAME: "bay", LOG_LEVEL: "warn" },
});
alepha.with(AlephaCommand).with(AlephaBayCli);

const pidProxy = Boolean(process.env.FIXTURE_PID_PROXY);
const limitTools = Boolean(process.env.FIXTURE_LIMIT_TOOLS);
const version = process.env.FIXTURE_VERSION;
const crashMs = Number(process.env.FIXTURE_CRASH_MS);
const busyStopMs = Number(process.env.FIXTURE_BUSY_STOP_MS);
const stateFull =
  process.env.FIXTURE_STATE_FULL === "always" ||
  (process.env.FIXTURE_STATE_FULL === "successor" &&
    Boolean(process.env.BAY_HANDOFF_FROM));
if (busyStopMs || pidProxy || limitTools || version || crashMs || stateFull) {
  alepha.inject(LifecycleCommand).onDaemon = (daemonContainer) => {
    if (pidProxy) {
      daemonContainer.inject(AppProxy).handle = async () =>
        new Response(String(process.pid));
    }
    if (busyStopMs) {
      const { tcp } = daemonContainer.inject(StackTcpSync);
      const stop = tcp.stop.bind(tcp);
      tcp.stop = () => {
        Bun.sleepSync(busyStopMs);
        stop();
      };
    }
    if (stateFull) {
      const store = daemonContainer.inject(StateStore);
      Object.assign(store, {
        persist: async () => {
          if (!store.isFrozen) throw new Error("ENOSPC: no space left");
        },
      });
    }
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
  };
}

run(alepha);
