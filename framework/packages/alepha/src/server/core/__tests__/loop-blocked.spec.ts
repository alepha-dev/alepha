import { Alepha, RuntimeRulesProvider, RuntimeViolationRecorder } from "alepha";
import {
  $action,
  ServerEventLoopProbe,
  ServerProvider,
  serverRulesOptions,
} from "alepha/server";
import { describe, it } from "vitest";

// #Q5309: `loop.blocked`, synchronous work that held the event loop.

/**
 * Hold the event loop for `ms`, as a synchronous sort or parse would.
 */
const block = (ms: number) => {
  const until = performance.now() + ms;
  while (performance.now() < until) {
    // spin
  }
};

class Api {
  heavy = $action({
    method: "GET",
    path: "/heavy",
    handler: async () => {
      // Yield once, so the probe's timer is armed before the block.
      await new Promise((resolve) => setTimeout(resolve, 5));
      block(150);
      return "ok";
    },
  });
}

const boot = async () => {
  const alepha = Alepha.create({ env: { SERVER_PORT: 0 } }).with(Api);
  const violations = alepha.inject(RuntimeViolationRecorder);
  alepha.inject(RuntimeRulesProvider).options.coldStart = false;
  alepha.store.mut(serverRulesOptions, (current) => ({
    ...current,
    "loop.blocked": { ...current["loop.blocked"], limit: 50 },
  }));
  await alepha.start();
  return {
    alepha,
    violations,
    probe: alepha.inject(ServerEventLoopProbe),
    hostname: alepha.inject(ServerProvider).hostname,
  };
};

describe("loop.blocked", () => {
  it("is off under test unless a spec starts it", async ({ expect }) => {
    const { alepha, probe } = await boot();
    expect(probe.supported()).toBe(false);
    await alepha.stop();
  });

  it("names the one request in flight, with no stack", async ({ expect }) => {
    const { alepha, probe, hostname, violations } = await boot();
    probe.start();
    await fetch(`${hostname}/api/heavy`);
    await expect.poll(() => violations.of("loop.blocked").length).toBe(1);
    const violation = violations.expectOne("loop.blocked");
    expect(violation).toMatchObject({
      route: "/api/heavy",
      method: "GET",
      limit: 50,
      unit: "ms",
      context: { inFlight: 1, stack: "none" },
    });
    expect(violation.stack).toBeUndefined();
    expect(violation.measured).toBeGreaterThanOrEqual(100);
    probe.stop();
    await alepha.stop();
  });

  it("lists the requests in flight as suspects when there are several", async ({
    expect,
  }) => {
    const { alepha, probe, hostname, violations } = await boot();
    probe.start();
    await Promise.all([
      fetch(`${hostname}/api/heavy`),
      fetch(`${hostname}/api/heavy`),
    ]);
    await expect
      .poll(() => violations.of("loop.blocked").length)
      .toBeGreaterThan(0);
    const [first] = violations.of("loop.blocked");
    if (first.context.inFlight === 2) {
      expect(first.route).toBeUndefined();
      expect(first.context.suspects).toBe("GET /api/heavy");
    }
    probe.stop();
    await alepha.stop();
  });

  it("names a job run that blocked, not a request", async ({ expect }) => {
    const { alepha, probe, violations } = await boot();
    probe.start();
    await alepha
      .inject(RuntimeRulesProvider)
      .runUnit({ kind: "job", route: "nightly-report" }, async () => {
        await new Promise((resolve) => setTimeout(resolve, 5));
        block(150);
      });
    await expect.poll(() => violations.of("loop.blocked").length).toBe(1);
    expect(violations.expectOne("loop.blocked")).toMatchObject({
      route: "nightly-report",
      context: { inFlight: 1, kind: "job" },
    });
    probe.stop();
    await alepha.stop();
  });
});
