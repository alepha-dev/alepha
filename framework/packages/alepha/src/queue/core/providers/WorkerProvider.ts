import {
  $hook,
  $inject,
  $store,
  AbortedError,
  Alepha,
  type Infer,
  type ZType,
} from "alepha";
import { DateTimeProvider } from "alepha/datetime";
import { $logger } from "alepha/logger";
import { Tracer } from "alepha/tracing";

import {
  type QueueWorkerOptions,
  queueWorkerOptions,
} from "../atoms/queueWorkerOptions.ts";
import { QueueCodec } from "./QueueCodec.ts";
import { QueueProvider } from "./QueueProvider.ts";

export { type QueueWorkerOptions, queueWorkerOptions };

// ---------------------------------------------------------------------------------------------------------------------

export class WorkerProvider {
  protected readonly log = $logger();
  protected readonly options = $store(queueWorkerOptions);
  protected readonly alepha = $inject(Alepha);
  protected readonly queueProvider = $inject(QueueProvider);
  protected readonly dateTimeProvider = $inject(DateTimeProvider);
  protected readonly codec = $inject(QueueCodec);
  protected readonly tracer = $inject(Tracer);

  protected workerPromises: Array<Promise<void>> = [];
  protected workersRunning = 0;
  /**
   * True from the start hook that started the workers until stop begins.
   * `wakeUp()` starts a missing worker only while it holds: a worker started
   * during a drain, or after it, is one no stop would ever end.
   */
  protected polling = false;
  /**
   * Which run of the app the workers belong to, moved on when they are told to
   * stop. A worker stop gave up waiting for ends when its handler returns,
   * even in an app started again meanwhile.
   */
  protected generation = 0;
  /**
   * Cuts a poll wait short (`wakeUp()`, stop). Never a handler's signal:
   * `wakeUp()` aborts it whenever a message arrives.
   */
  protected abortController: AbortController | undefined;
  /**
   * One controller per message being processed, its handler's ambient
   * signal (#E85). Aborted only when stop gives up waiting for it.
   */
  protected readonly messageControllers = new Set<AbortController>();
  protected workerIntervals: Record<number, number> = {};
  protected consumers: Array<QueueConsumer> = [];
  protected nextConsumerIndex = 0;

  /**
   * Register a consumer to be polled by the worker loop.
   *
   * Call this before the `start` hook fires: this provider's own start hook
   * runs at `priority: "last"`, so a registration made from any normal
   * start hook lands in time.
   */
  public register(consumer: QueueConsumer<any>): void {
    // Guard against a restart re-registering the same consumer: `consumers`
    // was only ever appended to and never cleared on stop, so a second
    // start()/stop() cycle in one process (tests, a serverless warm reuse)
    // ran every handler twice.
    if (!this.consumers.includes(consumer)) {
      this.consumers.push(consumer);
    }
  }

  protected readonly start = $hook({
    on: "start",
    priority: "last",
    handler: () => {
      if (this.consumers.length > 0) {
        this.polling = true;
        const drain = this.drainMs(this.alepha.stopTimeout);
        if (this.drainTimeout > drain) {
          this.log.warn(
            `queueWorkerOptions.drainTimeout is ${this.drainTimeout}ms, but the app stops within ${this.alepha.stopTimeout}ms: in-flight messages are given ${drain}ms`,
          );
        }
        this.startWorkers();
        this.log.debug(
          `Watching for ${this.consumers.length} queue${this.consumers.length > 1 ? "s" : ""} with ${this.options.concurrency} worker${
            this.options.concurrency > 1 ? "s" : ""
          }.`,
        );
      }
    },
  });

  // -------------------------------------------------------------------------------------------------------------------

  // Engine part - this is the part that will run the workers and process the messages

  /**
   * Start the workers.
   * This method will create an endless loop that will check for new messages!
   */
  protected startWorkers(): void {
    this.abortController ??= new AbortController();
    const workerToStart = this.options.concurrency - this.workersRunning;
    const generation = this.generation;

    for (let i = 0; i < workerToStart; i++) {
      this.workersRunning += 1;
      this.log.debug(`Starting worker n-${i}`);

      const workerLoop = async () => {
        while (this.workersRunning > 0 && generation === this.generation) {
          this.log.trace(`Worker n-${i} is checking for new messages`);

          // A backend blip must not end the loop. `getNextMessage` talks to
          // the queue provider (Redis, Cloudflare), so a transient error here
          // is expected, and letting it escape killed the worker for good:
          // at the default concurrency of 1 the queue silently stopped being
          // polled, with nothing to restart it but a local `push()`.
          let next: NextMessage | undefined;
          try {
            next = await this.getNextMessage();
          } catch (error) {
            this.log.error(
              `Worker n-${i} failed to fetch the next message; backing off`,
              error,
            );
            await this.waitForNextMessage(i);
            continue;
          }

          if (next) {
            this.workerIntervals[i] = 0;
            // Swallow here, NOT in `processMessage`. On this transport the
            // message is already popped and gone, so there is nothing to
            // redeliver: logging is all we can do, and the loop must
            // survive. Push-based transports (Cloudflare) need the error to
            // escape instead so the broker can retry; see
            // `WorkerdWorkerProvider.onQueueMessage`.
            try {
              await this.processMessage(next);
            } catch (e) {
              this.log.error("Failed to process message", e);
            }
          } else {
            await this.waitForNextMessage(i);
          }
        }
        this.log.info(`Worker n-${i} has stopped`);
        // Only decrement if we're not already at 0 (shutdown case), and never
        // the count of a later run.
        if (this.workersRunning > 0 && generation === this.generation) {
          this.workersRunning -= 1;
        }
      };

      this.workerPromises.push(
        workerLoop().catch((e) => {
          this.log.error(`Worker n-${i} has crashed`, e);
          // Always decrement on crash, regardless of shutdown state
          if (generation === this.generation) {
            this.workersRunning = Math.max(0, this.workersRunning - 1);
          }
        }),
      );
    }
  }

  protected readonly stop = $hook({
    on: "stop",
    handler: async () => {
      if (this.consumers.length > 0) {
        await this.stopWorkers();
      }
    },
  });

  /**
   * Wait for the next message, where `n` is the worker number.
   *
   * This method will wait for a certain amount of time, increasing the wait time again if no message is found.
   */
  protected async waitForNextMessage(n: number): Promise<void> {
    const intervals = this.workerIntervals;
    const milliseconds = intervals[n] || this.options.interval;

    this.log.trace(`Worker n-${n} is waiting for ${milliseconds}ms.`);

    if (this.abortController?.signal.aborted) {
      this.log.warn(`Worker n-${n} aborted.`);
      return;
    }

    await this.dateTimeProvider.wait(milliseconds, {
      signal: this.abortController?.signal,
    });

    if (intervals[n]) {
      if (intervals[n] < this.options.maxInterval) {
        intervals[n] = intervals[n] * 2;
      }
    } else {
      intervals[n] = milliseconds;
    }
  }

  /**
   * Get the next message.
   */
  protected async getNextMessage(): Promise<undefined | NextMessage> {
    const len = this.consumers.length;
    for (let i = 0; i < len; i++) {
      const idx = (this.nextConsumerIndex + i) % len;
      const consumer = this.consumers[idx];
      const message = await consumer.provider.pop(consumer.name);
      if (message) {
        this.nextConsumerIndex = (idx + 1) % len;
        return { message, consumer };
      }
    }
  }

  /**
   * Process a message from a queue.
   *
   * **Throws on failure, deliberately.** Callers decide what a failure
   * means for their transport: the polling loop logs and moves on (the
   * message is already gone), while the Cloudflare consumer lets it escape
   * so the runtime calls `msg.retry()` and the message can reach the
   * configured dead-letter queue. Catching here made that DLQ unreachable.
   */
  protected async processMessage(response: {
    message: any;
    consumer: QueueConsumer;
  }) {
    const { message, consumer } = response;

    const { headers, payload } = this.codec.decodeEnvelope(
      consumer.schema,
      message,
    );
    const controller = new AbortController();
    this.messageControllers.add(controller);
    try {
      await this.alepha.context.run(
        () =>
          // The consumer's root (#E86): a new trace, linked to the producer's
          // span rather than its child.
          this.tracer.recording
            ? this.tracer.startRoot(
                `queue ${consumer.name}`,
                {
                  kind: "consumer",
                  linkTo: [headers.traceparent],
                  attributes: {
                    "messaging.operation.type": "process",
                    "messaging.destination.name": consumer.name,
                  },
                },
                () => consumer.handler({ payload }),
              )
            : consumer.handler({ payload }),
        { signal: controller.signal },
      );
    } finally {
      this.messageControllers.delete(controller);
    }
  }

  /**
   * Take no further message: each worker ends after the one it is processing.
   * Waits for nothing; the stop hook does.
   */
  public stopPolling(): void {
    this.polling = false;
    this.workersRunning = 0;
    this.generation += 1;

    this.log.trace("Stopping workers...");
    this.abortController?.abort(new AbortedError("Queue workers stopping"));
  }

  /**
   * How long stop waits, after aborting the messages the drain left, for their
   * handlers to return.
   */
  protected readonly abortGraceMs: number = 1_000;

  /**
   * What the workers leave of `stop()`'s time to the hooks that come after
   * them.
   */
  protected readonly stopReserveMs = 500;

  /**
   * `drainTimeout` as configured.
   */
  protected get drainTimeout(): number {
    return this.options.drainTimeout ?? 5_000;
  }

  /**
   * How long to wait for the messages in progress before aborting them, when
   * `stop()` has `left` ms left.
   *
   * `drainTimeout` counts from the moment `stop()` began, not from this hook:
   * the jobs drain first, and the messages had that time too. So the two waits
   * overlap instead of adding up past what `stop()` has.
   */
  protected drainMs(left: number): number {
    const elapsed = this.alepha.stopTimeout - left;
    return Math.max(
      0,
      Math.min(
        this.drainTimeout - elapsed,
        left - this.abortGraceMs - this.stopReserveMs,
      ),
    );
  }

  /**
   * Stop the workers.
   *
   * Waits for the messages in progress, aborts those left at the end of the
   * drain, then gives their handlers a short grace. A handler that ignores its
   * signal is not waited for: its worker ends when it returns.
   */
  protected async stopWorkers() {
    this.stopPolling();

    this.log.trace("Waiting for workers to finish...");
    const drained = await this.workersEndWithin(
      this.drainMs(this.alepha.stopTimeLeft),
    );
    if (!drained) {
      if (this.messageControllers.size > 0) {
        this.log.warn(
          `Aborting ${this.messageControllers.size} in-flight message(s) after drain timeout`,
        );
      }
      for (const controller of this.messageControllers) {
        controller.abort(
          new AbortedError("Queue workers stopping: drain timeout reached"),
        );
      }
      const left = this.alepha.stopTimeLeft - this.stopReserveMs;
      const ended = await this.workersEndWithin(
        Math.max(0, Math.min(this.abortGraceMs, left)),
      );
      if (!ended) {
        this.log.warn(
          this.messageControllers.size > 0
            ? `${this.messageControllers.size} message(s) ignored the abort, stopping without them`
            : "A worker is still waiting on the queue, stopping without it",
        );
      }
    }

    // Leave nothing from this run behind: `startWorkers()` only creates a
    // controller when none exists, so the aborted one used to survive into
    // the next start and every poll saw an already-aborted signal (no
    // backoff, no wait, a hot loop on the queue).
    this.abortController = undefined;
    this.workerPromises = [];
    this.workerIntervals = {};
  }

  /**
   * Whether every worker ended within `ms`.
   */
  protected async workersEndWithin(ms: number): Promise<boolean> {
    // Cancelled once the workers are done, so a quick stop leaves no timer.
    const deadline = new AbortController();
    const ended = await Promise.race([
      Promise.all(this.workerPromises).then(() => true),
      this.dateTimeProvider
        .wait(ms, { signal: deadline.signal })
        .then(() => false),
    ]);
    deadline.abort(new AbortedError("Queue workers drained"));
    return ended;
  }

  /**
   * Force the workers to get back to work.
   *
   * Does nothing before the workers have started, once stop has begun, or
   * when no consumer is registered.
   */
  public wakeUp(): void {
    if (!this.polling) {
      return;
    }

    this.log.debug("Waking up workers...");
    // Cuts a poll wait short; never a handler's signal.
    this.abortController?.abort(new AbortedError("Queue workers woken up"));
    this.abortController = new AbortController();

    // if no workers are running, start them, (should not happen, but just in case)
    this.startWorkers();
  }
}

/**
 * A queue the worker loop should drain.
 *
 * Registered imperatively via {@link WorkerProvider.register} rather than
 * discovered from a primitive: queues are an internal transport under
 * `$job`, not something applications declare.
 */
export interface QueueConsumer<T extends ZType = ZType> {
  /**
   * Logical queue name, used as the backend key.
   */
  name: string;

  /**
   * Payload schema. Messages are decoded against it before the handler runs.
   */
  schema: T;

  /**
   * Backend this queue lives on.
   */
  provider: QueueProvider;

  /**
   * Invoked once per message. A throw loses the message on polling backends;
   * see {@link WorkerProvider.processMessage}.
   */
  handler: (message: { payload: Infer<T> }) => Promise<void>;
}

export interface NextMessage {
  consumer: QueueConsumer;
  message: string;
}
