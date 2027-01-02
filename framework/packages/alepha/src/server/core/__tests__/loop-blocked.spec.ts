import { Alepha, RuntimeRulesProvider, RuntimeViolationRecorder } from "alepha";
import {
  $action,
  ServerEventLoopProbe,
  ServerProvider,
  serverRulesOptions,
} from "alepha/server";
import { ServerLinksProvider } from "alepha/server/links";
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

  light = $action({
    method: "GET",
    path: "/light",
    handler: () => "ok",
  });

  allowed = $action({
    method: "GET",
    path: "/allowed",
    rules: {
      "loop.blocked": { enabled: false, reason: "a spec's blocking action" },
    },
    handler: async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
      block(150);
      return "ok";
    },
  });
}

const boot = async () => {
  const alepha = Alepha.create({ env: { SERVER_PORT: 0 } })
    .with(Api)
    .with(ServerLinksProvider);
  const violations = alepha.inject(RuntimeViolationRecorder);
  alepha.inject(RuntimeRulesProvider).options.coldStart = false;
  alepha.store.mut(serverRulesOptions, (current) => ({
    ...current,
    "loop.blocked": { ...current["loop.blocked"], limit: 50 },
  }));
  await alepha.start();
  const probe = alepha.inject(ServerEventLoopProbe);
  // These blocks spin for real: on a starved machine one could get under a
  // tenth of a CPU, and name no route. `loop-blocked-cpu.spec.ts` covers that.
  probe.options.idleCpuRatio = 0;
  return {
    alepha,
    violations,
    probe,
    hostname: alepha.inject(ServerProvider).hostname,
  };
};

/**
 * The violations of the spec's own 150 ms block that name `route`, alone or
 * among the suspects. A busy machine holds the loop too, at any moment and
 * for any time: the probe rightly reports it, so a spec never counts every
 * violation (#Q6647).
 */
const heldBy = (violations: RuntimeViolationRecorder, route: string) =>
  violations.of("loop.blocked").filter(
    (it) =>
      it.measured >= 100 &&
      (it.route === route ||
        String(it.context.suspects ?? "")
          .split(", ")
          .some((suspect) => suspect.endsWith(` ${route}`))),
  );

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
    const held = () => heldBy(violations, "/api/heavy");
    await expect.poll(() => held().length).toBeGreaterThan(0);
    const [violation] = held();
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

  const batch = (hostname: string, actions: string[]) =>
    fetch(`${hostname}/api/_batch`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(actions.map((action) => ({ action }))),
    });

  it("names the batched action that blocked, not POST /api/_batch (#Q5841)", async ({
    expect,
  }) => {
    const { alepha, probe, hostname, violations } = await boot();
    probe.start();
    const res = await batch(hostname, ["heavy"]);
    expect(res.status).toBe(200);
    const held = () => heldBy(violations, "/api/heavy");
    await expect.poll(() => held().length).toBeGreaterThan(0);
    expect(held()[0]).toMatchObject({
      route: "/api/heavy",
      method: "GET",
      context: { inFlight: 1, kind: "request", stack: "none" },
    });
    probe.stop();
    await alepha.stop();
  });

  it("lists a batch's entries, never the batch, as suspects (#Q5841)", async ({
    expect,
  }) => {
    const { alepha, probe, hostname, violations } = await boot();
    probe.start();
    await batch(hostname, ["light", "heavy"]);
    const held = () => heldBy(violations, "/api/heavy");
    await expect.poll(() => held().length).toBeGreaterThan(0);
    const [first] = held();
    expect(first.route).not.toBe("/api/_batch");
    expect(String(first.context.suspects ?? "")).not.toContain("_batch");
    if (first.context.inFlight === 2) {
      expect(first.route).toBeUndefined();
      expect(first.context.suspects).toBe("GET /api/light, GET /api/heavy");
    } else {
      // The light entry ended before the probe's last tick: the heavy one is
      // alone.
      expect(first.route).toBe("/api/heavy");
    }
    probe.stop();
    await alepha.stop();
  });

  it("applies a batched action's own rules overrides (#Q5841)", async ({
    expect,
  }) => {
    const { alepha, probe, hostname, violations } = await boot();
    probe.start();
    const res = await batch(hostname, ["allowed"]);
    expect(res.status).toBe(200);
    // A few ticks after the block: a violation would have been judged.
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(heldBy(violations, "/api/allowed")).toEqual([]);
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
    const held = () => heldBy(violations, "nightly-report");
    await expect.poll(() => held().length).toBeGreaterThan(0);
    expect(held()[0]).toMatchObject({
      route: "nightly-report",
      context: { inFlight: 1, kind: "job" },
    });
    probe.stop();
    await alepha.stop();
  });
});
