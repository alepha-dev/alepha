import {
  $hook,
  $inject,
  $store,
  Alepha,
  RuntimeRulesProvider,
  type RuntimeUnit,
} from "alepha";

import { serverRulesOptions } from "../atoms/serverRulesOptions.ts";
import { ServerRouterProvider } from "./ServerRouterProvider.ts";

/**
 * The `loop.blocked` runtime rule: a handler that runs synchronous work (a
 * large `JSON.parse`, a sort, a regex, a sync crypto call) freezes every
 * other request of the process while it runs.
 *
 * Detected by a probe: an unref'd timer every `intervalMs`, whose lateness
 * is how long the loop was held. `monitorEventLoopDelay` measures the same
 * on Node and Bun, but as a histogram with no timestamp, which cannot say
 * which request was being served.
 *
 * Attributed to the work in flight when the timer fired late: the router's
 * requests, the job runs and websocket messages (`RuntimeRulesProvider`), and
 * those that ended since the timer's last run, since the work that blocked
 * is often already done. A batch request counts as its local entries, each
 * a unit of its own with its action's route. With one,
 * the violation names its route; with several, it names none and lists them
 * as suspects. It carries no stack:
 * the blocking code has returned by the time the probe runs, and any stack
 * taken here would be the probe's own.
 *
 * Off on workerd, whose clock does not move during synchronous work (and
 * which enforces its own CPU limits), and under test, where timers are a
 * spec's to control.
 */
export class ServerEventLoopProbe {
  protected readonly alepha = $inject(Alepha);
  protected readonly runtimeRules = $inject(RuntimeRulesProvider);
  protected readonly router = $inject(ServerRouterProvider);
  protected readonly rules = $store(serverRulesOptions);

  public options = {
    /**
     * How often the probe's timer is due, in ms.
     */
    intervalMs: 20,
  };

  protected timer?: ReturnType<typeof setTimeout>;
  protected due = 0;

  /**
   * The requests that ended since the last tick. A block's own request
   * often ends before the late timer runs (its response is sent in the same
   * turn), so it is among the suspects with those still in flight.
   */
  protected endedSinceTick: RuntimeUnit[] = [];

  protected readonly onResponseEnd = $hook({
    on: "server:response:end",
    handler: ({ unit }) => {
      if (this.timer) {
        this.endedSinceTick.push(unit);
      }
    },
  });

  protected readonly onReady = $hook({
    on: "ready",
    handler: () => {
      if (this.supported()) {
        this.start();
      }
    },
  });

  protected readonly onStop = $hook({
    on: "stop",
    handler: () => {
      this.stop();
    },
  });

  /**
   * Whether the probe runs here: a server on Node or Bun, not under test,
   * with the rule on.
   */
  public supported(): boolean {
    return (
      this.rules["loop.blocked"].enabled &&
      !this.alepha.isTest() &&
      !this.alepha.isServerless() &&
      !this.alepha.isBrowser()
    );
  }

  /**
   * Start probing. Called on `ready` where the probe is supported; a spec
   * may call it itself.
   */
  public start(): void {
    this.stop();
    this.schedule();
  }

  public stop(): void {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = undefined;
    }
    this.endedSinceTick = [];
  }

  protected schedule(): void {
    this.due = this.runtimeRules.now() + this.options.intervalMs;
    this.timer = setTimeout(() => this.tick(), this.options.intervalMs);
    // Never what keeps the process alive.
    (this.timer as { unref?: () => void }).unref?.();
  }

  /**
   * The timer fired: as late as the loop was held.
   */
  protected tick(): void {
    const blockedMs = this.runtimeRules.now() - this.due;
    if (blockedMs > 0) {
      this.judge(blockedMs);
    } else {
      this.runtimeRules.takeEndedRuns();
    }
    this.endedSinceTick = [];
    if (this.timer) {
      this.schedule();
    }
  }

  protected judge(blockedMs: number): void {
    const units = new Set([
      ...this.router.inFlightRequests(),
      ...this.endedSinceTick,
      ...this.runtimeRules.runningUnits(),
      ...this.runtimeRules.takeEndedRuns(),
    ]);
    // A batch request whose local entries are among them is judged through
    // its entries (#Q5841): the batch itself only parsed and joined them, and
    // naming `POST /api/_batch` says nothing about which action held the
    // loop. A batch with no entry among them (its own work) stays, and so
    // does one with a remote entry, whose work runs in the batch's unit.
    for (const unit of units) {
      if (unit.parent && unit.parent.state.batchRemote !== true) {
        units.delete(unit.parent);
      }
    }
    const inFlight = [...units];
    const options = this.rules["loop.blocked"];
    if (inFlight.length === 1) {
      this.runtimeRules.judge({
        rule: "loop.blocked",
        options,
        measured: blockedMs,
        unit: "ms",
        runtimeUnit: inFlight[0],
        context: { inFlight: 1, kind: inFlight[0].kind, stack: "none" },
      });
      return;
    }
    this.runtimeRules.judge({
      rule: "loop.blocked",
      options,
      measured: blockedMs,
      unit: "ms",
      // No unit: with none or several in flight, no route can be named.
      runtimeUnit: undefined,
      context: {
        inFlight: inFlight.length,
        ...(inFlight.length > 0 ? { suspects: this.suspects(inFlight) } : {}),
        stack: "none",
      },
    });
  }

  /**
   * The requests that may have held the loop, as `METHOD route`, at most
   * ten.
   */
  protected suspects(units: RuntimeUnit[]): string {
    return [
      ...new Set(
        units.map((unit) =>
          unit.kind === "request"
            ? `${unit.method ?? ""} ${unit.route}`.trim()
            : `${unit.kind} ${unit.route}`,
        ),
      ),
    ]
      .slice(0, 10)
      .join(", ");
  }
}
