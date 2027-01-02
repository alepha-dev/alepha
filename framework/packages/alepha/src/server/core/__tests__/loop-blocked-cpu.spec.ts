import {
  Alepha,
  RuntimeRulesProvider,
  type RuntimeUnit,
  RuntimeViolationRecorder,
} from "alepha";
import { MemoryDestinationProvider } from "alepha/logger";
import {
  AlephaServer,
  ServerEventLoopProbe,
  serverRulesOptions,
} from "alepha/server";
import { describe, it } from "vitest";

/**
 * The clock the rules time with, moved by the spec.
 */
class ManualClock extends RuntimeRulesProvider {
  public time = 1000;

  public override now(): number {
    return this.time;
  }
}

/**
 * The probe with its CPU time set by the spec, and its tick called by it:
 * everything between `start()` and `stall()` is synchronous, so its own timer
 * never fires.
 */
class ManualProbe extends ServerEventLoopProbe {
  public cpu: number | undefined = 500;

  protected override cpuTime(): number | undefined {
    return this.cpu;
  }

  /**
   * The timer fires `blockedMs` late, the process having spent `cpuMs`.
   */
  public stall(clock: ManualClock, blockedMs: number, cpuMs: number): void {
    clock.time += this.options.intervalMs + blockedMs;
    if (this.cpu !== undefined) {
      this.cpu += cpuMs;
    }
    this.tick();
  }

  public readCpuTime(): number | undefined {
    return super.cpuTime();
  }
}

/**
 * Whether the app held the event loop or the machine did (#Q6938).
 */
describe("loop.blocked and the CPU time of the stall", () => {
  const boot = async () => {
    const alepha = Alepha.create()
      .with({ provide: RuntimeRulesProvider, use: ManualClock })
      .with({ provide: ServerEventLoopProbe, use: ManualProbe })
      .with(AlephaServer);
    const recorder = alepha.inject(RuntimeViolationRecorder);
    const clock = alepha.inject(ManualClock);
    clock.options.coldStart = false;
    await alepha.start();
    const probe = alepha.inject(ManualProbe);
    /**
     * One stall, with `units` running through it.
     */
    const stall = async (
      blockedMs: number,
      cpuMs: number,
      units: Array<Partial<RuntimeUnit> & { route: string }> = [],
    ) => {
      const run = async (rest: typeof units): Promise<void> => {
        const [unit, ...others] = rest;
        if (unit) {
          return clock.runUnit({ kind: "job", ...unit }, () => run(others));
        }
        probe.start();
        // A tick on time first, which forgets the units that ended before.
        probe.stall(clock, 0, 0);
        probe.stall(clock, blockedMs, cpuMs);
        probe.stop();
      };
      await run(units);
      return recorder.of("loop.blocked");
    };
    return { alepha, probe, stall };
  };

  it("carries the CPU time of a stall the app worked through, and names its route", async ({
    expect,
  }) => {
    const { stall } = await boot();
    const violations = await stall(294, 290, [{ route: "nightly-report" }]);
    expect(violations).toHaveLength(1);
    expect(violations[0]).toMatchObject({
      route: "nightly-report",
      measured: 294,
      context: { inFlight: 1, kind: "job", cpuMs: 290 },
    });
    expect(violations[0].context.target).toBeUndefined();
  });

  it("carries it beside the suspects, and with nothing in flight", async ({
    expect,
  }) => {
    const { stall } = await boot();
    await stall(250, 400, [{ route: "a" }, { route: "b" }]);
    const violations = await stall(250, 240);
    expect(violations).toHaveLength(2);
    expect(violations[0].route).toBeUndefined();
    expect(violations[0].context).toMatchObject({
      inFlight: 2,
      suspects: "job a, job b",
      cpuMs: 400,
    });
    expect(violations[1].context).toEqual({
      inFlight: 0,
      cpuMs: 240,
      stack: "none",
    });
  });

  it("blames no route when the process was not running", async ({ expect }) => {
    const { stall } = await boot();
    await stall(419, 0, [{ route: "nightly-report" }]);
    const violations = await stall(419, 3, [{ route: "a" }, { route: "b" }]);
    expect(violations).toHaveLength(2);
    for (const [index, violation] of violations.entries()) {
      expect(violation.route).toBeUndefined();
      expect(violation.method).toBeUndefined();
      expect(violation.measured).toBe(419);
      expect(violation.context).toEqual({
        target: "process not running",
        inFlight: index + 1,
        cpuMs: index * 3,
        stack: "none",
      });
    }
  });

  it("calls it not running under a tenth of the stall only", async ({
    expect,
  }) => {
    const { stall } = await boot();
    await stall(300, 29);
    const violations = await stall(300, 30);
    expect(violations.map((it) => it.context.target)).toEqual([
      "process not running",
      undefined,
    ]);
  });

  it("applies the limit of the one unit in flight to both", async ({
    expect,
  }) => {
    const { stall } = await boot();
    const limited = (limit: number) => ({
      route: "limited",
      overrides: { "loop.blocked": { limit, reason: "a spec's own limit" } },
    });
    expect(await stall(150, 0, [limited(50)])).toHaveLength(1);
    expect(await stall(150, 150, [limited(50)])).toHaveLength(2);
    expect(await stall(300, 0, [limited(500)])).toHaveLength(2);
    expect(await stall(300, 300, [limited(500)])).toHaveLength(2);
  });

  it("logs each kind of stall, neither hiding the other", async ({
    expect,
  }) => {
    const { alepha, stall } = await boot();
    const logs = alepha.inject(MemoryDestinationProvider);
    const lines = () =>
      logs.logs.filter((it) => it.message.includes("loop.blocked"));
    await stall(419, 0);
    await stall(300, 300);
    await stall(419, 0);
    expect(lines()).toHaveLength(2);
  });

  it("stays silent for the one unit in flight that turned it off", async ({
    expect,
  }) => {
    const { stall } = await boot();
    const silent = {
      route: "sync-wait",
      overrides: {
        "loop.blocked": { enabled: false, reason: "waits synchronously" },
      },
    } as const;
    await stall(419, 0, [silent]);
    const violations = await stall(419, 400, [silent]);
    expect(violations).toEqual([]);
  });

  it("says nothing of the CPU where the runtime does not", async ({
    expect,
  }) => {
    const { probe, stall } = await boot();
    probe.cpu = undefined;
    const [violation] = await stall(300, 0, [{ route: "nightly-report" }]);
    expect(violation.route).toBe("nightly-report");
    expect(violation.context).not.toHaveProperty("cpuMs");
  });

  it("reads the process's own CPU time, in ms", async ({ expect }) => {
    const { alepha, probe } = await boot();
    expect(alepha.store.get(serverRulesOptions)["loop.blocked"].limit).toBe(
      200,
    );
    const { user, system } = process.cpuUsage();
    const read = probe.readCpuTime()!;
    expect(read).toBeGreaterThanOrEqual((user + system) / 1000);
    expect(read).toBeLessThan((user + system) / 1000 + 1000);
  });
});
