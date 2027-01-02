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
 * A violation carries `cpuMs`, the CPU time the process spent since the
 * timer was armed. Close to the stall, the process was working: a handler,
 * or garbage collection. Near zero, it was not running at all: the machine
 * had no CPU for it, or stopped it. No route is to blame then, so the
 * violation names none, lists no suspect, and carries a `target` of its own,
 * which keeps these stalls apart from the app's. A synchronous wait (a
 * blocking read, `execSync`) spends no CPU either and reads the same. Every
 * thread of the process counts, so the figure may exceed the stall: it tells
 * working from not running, and nothing finer.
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

    /**
     * The share of a stall spent on a CPU under which the process is said
     * not to have been running.
     */
    idleCpuRatio: 0.1,
  };

  protected timer?: ReturnType<typeof setTimeout>;
  protected due = 0;

  /**
   * The CPU time of the process when the timer was armed, in ms, or
   * `undefined` where the runtime does not say.
   */
  protected cpuAtSchedule?: number;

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
    this.cpuAtSchedule = this.cpuTime();
    this.timer = setTimeout(() => this.tick(), this.options.intervalMs);
    // Never what keeps the process alive.
    (this.timer as { unref?: () => void }).unref?.();
  }

  /**
   * The CPU time the process has spent since it started, all threads, user
   * and system, in ms. About a microsecond a call.
   */
  protected cpuTime(): number | undefined {
    if (
      typeof process === "undefined" ||
      typeof process.cpuUsage !== "function"
    ) {
      return undefined;
    }
    const { user, system } = process.cpuUsage();
    return (user + system) / 1000;
  }

  /**
   * The CPU time spent since the timer was armed, in whole ms.
   */
  protected cpuSinceSchedule(): number | undefined {
    const now = this.cpuTime();
    return now === undefined || this.cpuAtSchedule === undefined
      ? undefined
      : Math.max(0, Math.round(now - this.cpuAtSchedule));
  }

  /**
   * The timer fired: as late as the loop was held.
   */
  protected tick(): void {
    const blockedMs = this.runtimeRules.now() - this.due;
    if (blockedMs > 0) {
      this.judge(blockedMs, this.cpuSinceSchedule());
    } else {
      this.runtimeRules.takeEndedRuns();
    }
    this.endedSinceTick = [];
    if (this.timer) {
      this.schedule();
    }
  }

  protected judge(blockedMs: number, cpuMs?: number): void {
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
    const cpu: Record<string, number> = cpuMs === undefined ? {} : { cpuMs };
    if (cpuMs !== undefined && cpuMs < blockedMs * this.options.idleCpuRatio) {
      this.judgeNotRunning(blockedMs, cpuMs, inFlight);
      return;
    }
    if (inFlight.length === 1) {
      this.runtimeRules.judge({
        rule: "loop.blocked",
        options,
        measured: blockedMs,
        unit: "ms",
        runtimeUnit: inFlight[0],
        context: {
          inFlight: 1,
          kind: inFlight[0].kind,
          ...cpu,
          stack: "none",
        },
      });
      return;
    }
    this.runtimeRules.judge({
      rule: "loop.blocked",
      options,
      measured: blockedMs,
      unit: "ms",
      // No unit: with none or several in flight, no route can be named.
      runtimeUnit: null,
      context: {
        inFlight: inFlight.length,
        ...(inFlight.length > 0 ? { suspects: this.suspects(inFlight) } : {}),
        ...cpu,
        stack: "none",
      },
    });
  }

  /**
   * A stall the process did not run through: no route, no suspect, and a
   * fixed `target`, by which a reporter groups it apart.
   *
   * Work alone in flight still sets the limit, by its own `rules` override: a
   * handler known to wait synchronously, and allowed to, stays silent.
   */
  protected judgeNotRunning(
    blockedMs: number,
    cpuMs: number,
    inFlight: RuntimeUnit[],
  ): void {
    let options = this.rules["loop.blocked"];
    if (inFlight.length === 1) {
      const limit = this.runtimeRules.limitOf(
        "loop.blocked",
        options,
        inFlight[0],
      );
      if (limit === undefined) {
        return;
      }
      options = { ...options, limit, coldStartLimit: undefined };
    }
    this.runtimeRules.judge({
      rule: "loop.blocked",
      options,
      measured: blockedMs,
      unit: "ms",
      runtimeUnit: null,
      context: {
        target: "process not running",
        inFlight: inFlight.length,
        cpuMs,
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
