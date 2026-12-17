import { Alepha, RuntimeViolationRecorder } from "alepha";
import {
  AlephaServer,
  ServerMemoryProbe,
  serverRulesOptions,
} from "alepha/server";
import { describe, it } from "vitest";

const MB = 1024 * 1024;

describe("process.heap-growth (ServerMemoryProbe)", () => {
  it("emits process.heap-growth on monotonic per-window heapUsed trough growth exceeding limit", async ({
    expect,
  }) => {
    const alepha = Alepha.create({
      env: { NODE_ENV: "production", SERVER_PORT: 0 },
    });
    alepha.with(AlephaServer);
    alepha.store.mut(serverRulesOptions, (current) => ({
      ...current,
      "process.heap-growth": {
        ...current["process.heap-growth"],
        limit: 50,
        windows: 4,
        windowMs: 1000,
      },
    }));
    const recorder = alepha.inject(RuntimeViolationRecorder);
    const probe = alepha.inject(ServerMemoryProbe);

    // 4 consecutive windows with troughs 100 -> 120 -> 140 -> 165 MB (total +65 MB > 50 MB).
    // Include intra-window spikes so trough tracking (min per window) is exercised.
    probe.sample({ heapUsed: 150 * MB, rss: 200 * MB }, 0);
    probe.sample({ heapUsed: 100 * MB, rss: 200 * MB }, 500);
    // Close window 1 (trough 100), start window 2
    probe.sample({ heapUsed: 180 * MB, rss: 240 * MB }, 1000);
    probe.sample({ heapUsed: 120 * MB, rss: 240 * MB }, 1500);
    // Close window 2 (trough 120), start window 3
    probe.sample({ heapUsed: 190 * MB, rss: 260 * MB }, 2000);
    probe.sample({ heapUsed: 140 * MB, rss: 260 * MB }, 2500);
    // Close window 3 (trough 140), start window 4
    probe.sample({ heapUsed: 210 * MB, rss: 280 * MB }, 3000);
    probe.sample({ heapUsed: 165 * MB, rss: 280 * MB }, 3500);
    expect(recorder.of("process.heap-growth")).toHaveLength(0);

    // Close window 4 (trough 165) -> 4 monotonic troughs, +65 MB > 50 MB -> fires!
    probe.sample({ heapUsed: 170 * MB, rss: 290 * MB }, 4000);
    const violations = recorder.of("process.heap-growth");
    expect(violations).toHaveLength(1);
    expect(violations[0]?.measured).toBe(65);
    expect(violations[0]?.unit).toBe("MB");
    expect(violations[0]?.context?.target).toBe("heap");

    probe.stop();
  });

  it("resets monotonic streak when GC reclaims heap trough and ignores small growth below limit", async ({
    expect,
  }) => {
    const alepha = Alepha.create({
      env: { NODE_ENV: "production", SERVER_PORT: 0 },
    });
    alepha.with(AlephaServer);
    alepha.store.mut(serverRulesOptions, (current) => ({
      ...current,
      "process.heap-growth": {
        ...current["process.heap-growth"],
        limit: 50,
        windows: 3,
        windowMs: 1000,
      },
    }));
    const recorder = alepha.inject(RuntimeViolationRecorder);
    const probe = alepha.inject(ServerMemoryProbe);

    // Small growth (10 -> 15 -> 20 MB = +10 MB <= 50 MB) does not fire.
    probe.sample({ heapUsed: 10 * MB, rss: 50 * MB }, 0);
    probe.sample({ heapUsed: 15 * MB, rss: 50 * MB }, 1000);
    probe.sample({ heapUsed: 20 * MB, rss: 50 * MB }, 2000);
    probe.sample({ heapUsed: 25 * MB, rss: 50 * MB }, 3000);
    expect(recorder.of("process.heap-growth")).toHaveLength(0);

    probe.stop();

    // Trough rises then drops (GC reclaimed) -> streak resets, never fires.
    probe.sample({ heapUsed: 100 * MB, rss: 150 * MB }, 4000);
    probe.sample({ heapUsed: 180 * MB, rss: 200 * MB }, 5000);
    probe.sample({ heapUsed: 90 * MB, rss: 140 * MB }, 6000);
    probe.sample({ heapUsed: 120 * MB, rss: 160 * MB }, 7000);
    expect(recorder.of("process.heap-growth")).toHaveLength(0);

    probe.stop();
  });

  it("emits immediately when optional rssLimitMb is exceeded", async ({
    expect,
  }) => {
    const alepha = Alepha.create({
      env: { NODE_ENV: "production", SERVER_PORT: 0 },
    });
    alepha.with(AlephaServer);
    alepha.store.mut(serverRulesOptions, (current) => ({
      ...current,
      "process.heap-growth": {
        ...current["process.heap-growth"],
        rssLimitMb: 512,
      },
    }));
    const recorder = alepha.inject(RuntimeViolationRecorder);
    const probe = alepha.inject(ServerMemoryProbe);

    probe.sample({ heapUsed: 100 * MB, rss: 400 * MB }, 0);
    expect(recorder.of("process.heap-growth")).toHaveLength(0);

    probe.sample({ heapUsed: 120 * MB, rss: 600 * MB }, 100);
    const violations = recorder.of("process.heap-growth");
    expect(violations).toHaveLength(1);
    expect(violations[0]?.measured).toBe(600);
    expect(violations[0]?.limit).toBe(512);
    expect(violations[0]?.context?.target).toBe("rss");

    probe.stop();
  });

  it("reports supported() as false on serverless, workerd, and test environments", async ({
    expect,
  }) => {
    const serverless = Alepha.create({
      env: { NODE_ENV: "production", ALEPHA_SERVERLESS: "true" },
    });
    serverless.with(AlephaServer);
    expect(serverless.inject(ServerMemoryProbe).supported()).toBe(false);

    const testEnv = Alepha.create({
      env: { NODE_ENV: "test" },
    });
    testEnv.with(AlephaServer);
    expect(testEnv.inject(ServerMemoryProbe).supported()).toBe(false);

    const vps = Alepha.create({
      env: { NODE_ENV: "production" },
    });
    vps.with(AlephaServer);
    expect(vps.inject(ServerMemoryProbe).supported()).toBe(true);
  });

  it("fires on fractional MB growth just above limit (e.g. 64.3 MB over 64 MB)", async ({
    expect,
  }) => {
    const alepha = Alepha.create({ env: { LOG_LEVEL: "error" } });
    alepha.with(AlephaServer);
    const recorder = alepha.inject(RuntimeViolationRecorder);
    const probe = alepha.inject(ServerMemoryProbe);
    alepha.store.mut(serverRulesOptions, (rules) => ({
      ...rules,
      "process.heap-growth": {
        ...rules["process.heap-growth"],
        limit: 64,
        windows: 3,
        windowMs: 1000,
      },
    }));
    await alepha.start();
    try {
      const mb = 1024 * 1024;
      probe.sample({ heapUsed: 100 * mb, rss: 150 * mb }, 0);
      probe.sample({ heapUsed: 132 * mb, rss: 180 * mb }, 1500);
      probe.sample({ heapUsed: 164.3 * mb, rss: 210 * mb }, 3000);
      probe.sample({ heapUsed: 165 * mb, rss: 210 * mb }, 4500);

      const violation = recorder.expectOne("process.heap-growth");
      expect(violation.measured).toBe(64.3);
      expect(violation.limit).toBe(64);
    } finally {
      await alepha.stop();
    }
  });
});
