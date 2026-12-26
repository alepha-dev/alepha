import { $hook, $inject, Alepha, type Infer, type ZType, z } from "alepha";
import type { LogEntry } from "alepha/logger";
import { describe, expect, test } from "vitest";

import {
  MemoryQueueProvider,
  QueueCodec,
  QueueProvider,
  queueWorkerOptions,
  WorkerProvider,
} from "../index.ts";

const payloadSchema = z.object({
  id: z.text(),
  count: z.integer(),
});

class TestWorkerProvider extends WorkerProvider {
  public workersRunning = 0;
  public workerIntervals: Record<number, number> = {};
  public abortController = new AbortController();
  protected override abortGraceMs: number = 1_000;
  public shortenGrace(): void {
    this.abortGraceMs = 10;
  }
  public waitForNextMessage(n: number): Promise<void> {
    return super.waitForNextMessage(n);
  }
}

/**
 * Every entry is emitted on the `log:entry` event whatever the active level, so a
 * test can observe what a worker logged without spying on its logger.
 */
const captureLogs = (app: Alepha) => {
  const entries: LogEntry[] = [];
  app.events.on("log:entry", (event) => {
    entries.push(event.entry);
  });
  return entries;
};

const messagesAt = (entries: LogEntry[], level: LogEntry["level"]) =>
  entries.filter((it) => it.level === level).map((it) => it.message);

/**
 * Builds a service that registers one queue consumer on start.
 *
 * Replaces the `$queue` / `$consumer` primitives these tests used to declare:
 * queues are now registered imperatively against `WorkerProvider`.
 */
const consumerService = <T extends ZType>(
  name: string,
  schema: T,
  handler: (message: { payload: Infer<T> }) => Promise<void>,
) =>
  class TestConsumerService {
    protected readonly queueProvider = $inject(QueueProvider);
    protected readonly workerProvider = $inject(WorkerProvider);

    // Default priority, so it lands before WorkerProvider's `priority: "last"`
    // start hook boots the polling loop.
    protected readonly registration = $hook({
      on: "start",
      handler: () => {
        this.workerProvider.register({
          name,
          schema,
          provider: this.queueProvider,
          handler,
        });
      },
    });
  };

describe("WorkerProvider", () => {
  const createTestApp = async (
    options: {
      workerConcurrency?: number;
      workerInterval?: number;
      workerMaxInterval?: number;
      workerDrainTimeout?: number;
      queueProvider?: any;
    } = {},
  ) => {
    const app = Alepha.create();

    app.store.mut(queueWorkerOptions, () => ({
      concurrency: options.workerConcurrency ?? 1,
      interval: options.workerInterval ?? 10,
      maxInterval: options.workerMaxInterval ?? 1000,
      drainTimeout: options.workerDrainTimeout,
    }));

    app.with({
      provide: WorkerProvider,
      use: TestWorkerProvider,
    });

    app.with({
      provide: QueueProvider,
      use: options.queueProvider ?? MemoryQueueProvider,
    });

    app.with(QueueCodec);

    return app;
  };

  /**
   * Encode + push + wake, resolved before `start()` so the container lock
   * does not reject a late inject.
   */
  const producerFor = (app: Alepha) => {
    const provider = app.inject(QueueProvider);
    const codec = app.inject(QueueCodec);
    const worker = app.inject(WorkerProvider);
    return async <T extends ZType>(
      queue: string,
      schema: T,
      payload: Infer<T>,
    ) => {
      await provider.push(queue, codec.encode(schema, payload));
      worker.wakeUp();
    };
  };

  describe("Worker Lifecycle", () => {
    test("should start workers when consumers are present", async () => {
      const app = await createTestApp();
      app.with(consumerService("test", payloadSchema, async () => {}));

      const workerProvider = app.inject(TestWorkerProvider);
      const logs = captureLogs(app);

      await app.start();

      expect(messagesAt(logs, "DEBUG")).toContain("Starting worker n-0");
      expect(workerProvider.workersRunning).toBe(1);

      await app.stop();
      expect(workerProvider.workersRunning).toBe(0);
    });

    test("should start multiple workers with concurrency", async () => {
      const app = await createTestApp({ workerConcurrency: 3 });
      app.with(consumerService("test", payloadSchema, async () => {}));

      const workerProvider = app.inject(TestWorkerProvider);
      const logs = captureLogs(app);

      await app.start();

      expect(messagesAt(logs, "DEBUG")).toContain("Starting worker n-0");
      expect(messagesAt(logs, "DEBUG")).toContain("Starting worker n-1");
      expect(messagesAt(logs, "DEBUG")).toContain("Starting worker n-2");
      expect(workerProvider.workersRunning).toBe(3);

      await app.stop();
      expect(workerProvider.workersRunning).toBe(0);
    });

    test("should not start workers when no consumers", async () => {
      const app = await createTestApp();

      const workerProvider = app.inject(TestWorkerProvider);
      const logs = captureLogs(app);

      await app.start();

      expect(
        messagesAt(logs, "DEBUG").some((it) => /Starting worker/.test(it)),
      ).toBe(false);
      expect(workerProvider.workersRunning).toBe(0);

      await app.stop();
    });
  });

  describe("WakeUp Functionality", () => {
    test("should wake up workers and start missing ones", async () => {
      const app = await createTestApp({ workerConcurrency: 2 });
      app.with(consumerService("test", payloadSchema, async () => {}));

      const workerProvider = app.inject(TestWorkerProvider);
      const logs = captureLogs(app);

      await app.start();
      expect(workerProvider.workersRunning).toBe(2);

      // Simulate worker crash by manually decrementing counter
      workerProvider.workersRunning = 1;

      // Call wakeUp - should detect missing worker and restart it
      workerProvider.wakeUp();

      expect(messagesAt(logs, "DEBUG")).toContain("Waking up workers...");
      expect(workerProvider.workersRunning).toBe(2);

      await app.stop();
    });

    test("should create new AbortController on wakeUp", async () => {
      const app = await createTestApp();
      app.with(consumerService("test", payloadSchema, async () => {}));

      const workerProvider = app.inject(TestWorkerProvider);

      await app.start();

      const oldController = workerProvider.abortController;
      expect(oldController.signal.aborted).toBe(false);

      workerProvider.wakeUp();

      const newController = workerProvider.abortController;
      expect(oldController.signal.aborted).toBe(true);
      expect(newController.signal.aborted).toBe(false);
      expect(newController).not.toBe(oldController);

      await app.stop();
    });

    // A hang is the failure here, so every wait has its own deadline and the
    // test a hard timeout: a stop that never resolves fails, it does not
    // stall the run.
    test("should not restart workers when woken up during a drain", async () => {
      let calls = 0;
      let started = () => {};
      const handlerStarted = new Promise<void>((resolve) => {
        started = resolve;
      });
      let push = async () => {};

      const app = await createTestApp({ workerDrainTimeout: 200 });
      const workerProvider = app.inject(TestWorkerProvider);
      app.with(
        consumerService("drain", payloadSchema, async () => {
          calls++;
          started();
          // Outlives the drain timeout, then does what a job dispatching a
          // follow-up does: push and wake the workers.
          await new Promise((r) => setTimeout(r, 300));
          await push();
        }),
      );
      const produce = producerFor(app);
      push = () => produce("drain", payloadSchema, { id: "next", count: 1 });

      try {
        await app.start();
        await push();
        await handlerStarted;

        const stopped = await Promise.race([
          app.stop().then(() => true),
          new Promise<boolean>((r) => setTimeout(() => r(false), 3000)),
        ]);

        expect(stopped).toBe(true);
        expect(workerProvider.workersRunning).toBe(0);
        expect(calls).toBe(1);
      } finally {
        // Ends any loop a failing run left behind.
        workerProvider.workersRunning = 0;
        workerProvider.abortController?.abort();
      }
    }, 10_000);

    test("should not start workers when woken up after a stop", async () => {
      const app = await createTestApp();
      app.with(consumerService("test", payloadSchema, async () => {}));

      const workerProvider = app.inject(TestWorkerProvider);

      await app.start();
      await app.stop();

      try {
        workerProvider.wakeUp();
        expect(workerProvider.workersRunning).toBe(0);
      } finally {
        workerProvider.workersRunning = 0;
        workerProvider.abortController?.abort();
      }
    }, 10_000);

    test("should not start workers when woken up with no consumer", async () => {
      const app = await createTestApp();
      const workerProvider = app.inject(TestWorkerProvider);

      await app.start();

      try {
        workerProvider.wakeUp();
        expect(workerProvider.workersRunning).toBe(0);
      } finally {
        workerProvider.workersRunning = 0;
        workerProvider.abortController?.abort();
      }

      await app.stop();
    }, 10_000);
  });

  describe("Stopping with a message in progress", () => {
    /**
     * A queue whose handler reports its signal, then does `run`.
     */
    const startLong = async (
      app: Alepha,
      run: (signal: AbortSignal) => Promise<void>,
    ) => {
      let started: (signal: AbortSignal) => void = () => {};
      const running = new Promise<AbortSignal>((resolve) => {
        started = resolve;
      });
      app.with(
        consumerService("long", payloadSchema, async () => {
          const signal = app.context.signal;
          started(signal);
          await run(signal);
        }),
      );
      const push = producerFor(app);
      await app.start();
      await push("long", payloadSchema, { id: "a", count: 1 });
      return { signal: await running, push };
    };

    // Longer than what `stop()` has.
    const outlivesStop = () =>
      new Promise<void>((resolve) => {
        setTimeout(resolve, 20_000).unref();
      });

    const untilAborted = (signal: AbortSignal) =>
      new Promise<void>((_, reject) => {
        signal.addEventListener("abort", () => reject(signal.reason), {
          once: true,
        });
      });

    // The default settings: the real 8 seconds of `stop()`.
    test("should stop in time, whether or not the handler looks at its signal", async () => {
      const defaults = async () => {
        const app = await createTestApp();
        app.store.mut(queueWorkerOptions, (it) => ({
          ...it,
          drainTimeout: queueWorkerOptions.options.default.drainTimeout,
        }));
        return app;
      };
      const [polite, deaf] = [await defaults(), await defaults()];
      const { signal: politeSignal } = await startLong(polite, untilAborted);
      const { signal: deafSignal } = await startLong(deaf, outlivesStop);

      await Promise.all([polite.stop(), deaf.stop()]);

      expect(politeSignal.aborted).toBe(true);
      expect(deafSignal.aborted).toBe(true);
    }, 15_000);

    test("should count the time other stop hooks took as drain", async () => {
      class SlowStop {
        protected readonly onStop = $hook({
          on: "stop",
          priority: "first",
          handler: () => new Promise<void>((r) => setTimeout(r, 300)),
        });
      }
      const app = await createTestApp({ workerDrainTimeout: 300 });
      app.with(SlowStop);
      let abortedAt = 0;
      const { signal } = await startLong(app, untilAborted);
      signal.addEventListener("abort", () => {
        abortedAt = performance.now();
      });

      const from = performance.now();
      let hooksOver = 0;
      app.events.on("stop", {
        priority: "first",
        callback: () => {
          hooksOver = performance.now();
        },
      });
      await app.stop();

      // Right after the slow hook, not 300 ms later.
      expect(hooksOver - from).toBeGreaterThan(250);
      expect(abortedAt - hooksOver).toBeLessThan(250);
    });

    test("should not let a message it gave up on work for the next start", async () => {
      const app = await createTestApp({ workerDrainTimeout: 10 });
      const workerProvider = app.inject(TestWorkerProvider);
      workerProvider.shortenGrace();
      let release: () => void = () => {};
      let inFlight = 0;
      let peak = 0;
      const { push } = await startLong(app, async () => {
        inFlight++;
        peak = Math.max(peak, inFlight);
        await new Promise<void>((resolve) => {
          release = resolve;
        });
        inFlight--;
      });

      const releaseFirst = release;
      await app.stop();
      await app.start();
      try {
        expect(workerProvider.workersRunning).toBe(1);
        releaseFirst();
        await expect.poll(() => inFlight).toBe(0);
        await new Promise((r) => setTimeout(r, 20));

        // The abandoned worker has ended: one worker, one message at a time.
        expect(workerProvider.workersRunning).toBe(1);
        peak = 0;
        await push("long", payloadSchema, { id: "b", count: 1 });
        await push("long", payloadSchema, { id: "c", count: 1 });
        await expect.poll(() => inFlight).toBe(1);
        await new Promise((r) => setTimeout(r, 50));
        expect(peak).toBe(1);
      } finally {
        await app.stop();
      }
    });

    test("should say at start that a drainTimeout does not fit in the stop", async () => {
      const app = await createTestApp({ workerDrainTimeout: 30_000 });
      app.with(consumerService("test", payloadSchema, async () => {}));
      const logs = captureLogs(app);
      await app.start();
      await app.stop();
      expect(messagesAt(logs, "WARN")).toContain(
        "queueWorkerOptions.drainTimeout is 30000ms, but the app stops within 8000ms: in-flight messages are given 6500ms",
      );

      const quiet = await createTestApp();
      quiet.with(consumerService("test", payloadSchema, async () => {}));
      const quietLogs = captureLogs(quiet);
      await quiet.start();
      await quiet.stop();
      expect(
        messagesAt(quietLogs, "WARN").filter((it) =>
          it.includes("drainTimeout"),
        ),
      ).toEqual([]);
    });
  });

  describe("Message Processing", () => {
    test("should process messages correctly", async () => {
      const messages: any[] = [];

      const app = await createTestApp({ workerInterval: 5 });
      app.with(
        consumerService("test", payloadSchema, async ({ payload }) => {
          messages.push(payload);
        }),
      );
      const push = producerFor(app);

      await app.start();

      await push("test", payloadSchema, { id: "msg1", count: 5 });
      await push("test", payloadSchema, { id: "msg2", count: 10 });

      await expect
        .poll(() => messages.length === 2, { timeout: 1000 })
        .toBeTruthy();
      expect(messages).toEqual([
        { id: "msg1", count: 5 },
        { id: "msg2", count: 10 },
      ]);

      await app.stop();
    });

    test("should handle message processing errors gracefully", async () => {
      const app = await createTestApp();
      app.with(
        consumerService("test", payloadSchema, async ({ payload }) => {
          if (payload.id === "error") {
            throw new Error("Processing error");
          }
        }),
      );
      const push = producerFor(app);

      const workerProvider = app.inject(TestWorkerProvider);
      const logs = captureLogs(app);

      await app.start();

      await push("test", payloadSchema, { id: "error", count: 1 });

      await expect
        .poll(() => messagesAt(logs, "ERROR").length > 0, { timeout: 500 })
        .toBeTruthy();

      // Worker should still be running after processing error
      expect(workerProvider.workersRunning).toBe(1);

      await app.stop();
    });
  });

  describe("Edge Cases", () => {
    test("should handle malformed JSON messages", async () => {
      const app = await createTestApp();
      app.with(consumerService("test", payloadSchema, async () => {}));

      const workerProvider = app.inject(TestWorkerProvider);
      const queueProvider = app.inject(QueueProvider);
      const logs = captureLogs(app);

      await app.start();

      // Push malformed JSON directly to the queue
      await queueProvider.push("test", "invalid-json");

      await expect
        .poll(() => messagesAt(logs, "ERROR").length > 0, { timeout: 500 })
        .toBeTruthy();

      const failure = logs.find(
        (it) => it.message === "Failed to process message",
      );
      expect(failure?.level).toBe("ERROR");
      expect(failure?.data).toBeInstanceOf(Error);

      // Worker should still be running
      expect(workerProvider.workersRunning).toBe(1);

      await app.stop();
    });

    test("should handle schema validation errors", async () => {
      const app = await createTestApp();
      app.with(consumerService("test", payloadSchema, async () => {}));

      const workerProvider = app.inject(TestWorkerProvider);
      const queueProvider = app.inject(QueueProvider);
      const logs = captureLogs(app);

      await app.start();

      // Push message with invalid schema
      await queueProvider.push(
        "test",
        JSON.stringify({
          payload: { id: 123, count: "invalid" }, // id should be string, count should be number
        }),
      );

      await expect
        .poll(() => messagesAt(logs, "ERROR").length > 0, { timeout: 500 })
        .toBeTruthy();

      const failure = logs.find(
        (it) => it.message === "Failed to process message",
      );
      expect(failure?.level).toBe("ERROR");
      expect(failure?.data).toBeInstanceOf(Error);

      // Worker should still be running
      expect(workerProvider.workersRunning).toBe(1);

      await app.stop();
    });

    test("should round-trip a payload through the wire format", async () => {
      // The producer encodes and the worker decodes exactly once each.
      // Anything whose encoded form differs from its runtime form used to
      // round-trip only by luck of JSON.stringify.
      const received: Array<{ id: string; at: string }> = [];

      const schema = z.object({
        id: z.text(),
        at: z.string().meta({ format: "date-time" }),
      });

      const app = await createTestApp({ workerInterval: 5 });
      app.with(
        consumerService("roundtrip", schema, async (msg) => {
          received.push(msg.payload as { id: string; at: string });
        }),
      );
      const push = producerFor(app);

      await app.start();

      const sent = { id: "a1", at: "2026-07-25T10:00:00.000Z" };
      await push("roundtrip", schema, sent);

      await expect
        .poll(() => received.length === 1, { timeout: 2000 })
        .toBeTruthy();
      expect(received).toEqual([sent]);

      await app.stop();
    });

    test("should keep polling after a pop() failure", async () => {
      // A transient backend error (a Redis blip) used to escape the worker
      // loop entirely: the .catch logged "crashed" and decremented
      // workersRunning, so at the default concurrency of 1 polling stopped
      // for good and queued work silently stopped being processed.
      let popCalls = 0;
      const processed: string[] = [];

      class FlakyQueueProvider extends MemoryQueueProvider {
        public override async pop(name: string) {
          popCalls++;
          if (popCalls <= 2) {
            throw new Error("backend unavailable");
          }
          return super.pop(name);
        }
      }

      const app = await createTestApp({
        workerInterval: 5,
        workerMaxInterval: 20,
        queueProvider: FlakyQueueProvider,
      });
      app.with(
        consumerService("flaky", payloadSchema, async (msg) => {
          processed.push(msg.payload.id);
        }),
      );
      const push = producerFor(app);

      const workerProvider = app.inject(TestWorkerProvider);
      await app.start();

      // Let the failing polls happen first.
      await new Promise((r) => setTimeout(r, 50));

      // The worker must still be alive to pick this up.
      expect(workerProvider.workersRunning).toBe(1);

      await push("flaky", payloadSchema, { id: "after-blip", count: 1 });

      await expect
        .poll(() => processed.length === 1, { timeout: 2000 })
        .toBeTruthy();
      expect(processed).toEqual(["after-blip"]);

      await app.stop();
    });

    test("should handle abort signal during wait", async () => {
      const app = await createTestApp({ workerInterval: 5000 });
      app.with(consumerService("test", payloadSchema, async () => {}));

      const workerProvider = app.inject(TestWorkerProvider);
      const logs = captureLogs(app);

      await app.start();

      // Abort the controller to simulate abort during wait
      workerProvider.abortController.abort();

      // This should detect the abort and return early
      await workerProvider.waitForNextMessage(0);

      expect(messagesAt(logs, "WARN")).toContain("Worker n-0 aborted.");

      await app.stop();
    });
  });
});
