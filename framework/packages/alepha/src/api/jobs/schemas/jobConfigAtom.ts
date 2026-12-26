import { $atom, type Infer, z } from "alepha";

export const jobConfig = $atom({
  name: "alepha.jobs",
  description: "Configuration for the $job primitive.",
  schema: z.object({
    sweepCron: z.text({
      description:
        "Cron expression for the sweep tick. Must be minute-granular at minimum (cron resolution). On Cloudflare Workers this expression is emitted into wrangler.jsonc by the build.",
    }),
    trimCron: z.text({
      description:
        "Cron expression for the trim tick, which purges the rows of jobs no longer registered and enforces each job's retention (how many rows and how many days of each status it keeps). Decoupled from `sweepCron` because trim is bounded by job execution rate, not retry latency: running it every sweep is wasted work for most apps.",
    }),
    sweepBatchSize: z
      .integer()
      .min(1)
      .describe(
        "Max rows a single sweep phase reads and acts on per tick. Bounds the work one tick can take on, and with it the memory one tick can hold: an outage turns the whole retrying population into rows the sweep matches at once, and a batch is that many rows in memory at once (the sweep reads the few columns it acts on, never a payload, steps or logs). A phase that fills its batch logs that it did, and the remainder is picked up next tick.",
      ),
    maxRedispatch: z
      .integer()
      .min(0)
      .describe(
        "How many times the sweep re-dispatches a `pending` row whose delivery was lost before giving up and marking it errored. A row still waiting for a free slot, or behind the messages a queue is serving, is not lost and is not counted. Counted separately from `attempt`, which only moves once a worker actually claims the row: a payload that kills the isolate between dispatch and claim never increments `attempt`, so without this it would loop forever with no terminal state. Set 0 to never re-dispatch.",
      ),
    retryBackoffBase: z
      .integer()
      .min(0)
      .describe(
        "First retry's backoff ceiling (ms). Attempt n waits a uniformly random time in [0, min(retryBackoffMax, base * 2^(n-1))] - full jitter, so a whole population of retrying jobs spreads out instead of hitting a struggling downstream together.",
      ),
    retryBackoffMax: z
      .integer()
      .min(0)
      .describe(
        "Ceiling for the exponential retry backoff (ms). Past this the curve flattens; the outbox row's scheduledAt stays the truth and the sweep remains the backstop either way.",
      ),
    staleThreshold: z
      .integer()
      .describe(
        "How long (ms) a `pending` row goes untouched before the sweep takes its delivery for lost and re-dispatches it. In direct mode, the process holding a row that waits for a free slot renews it, so it never gets that old.",
      ),
    runTimeout: z
      .integer()
      .describe(
        "Running age (ms) before assumed crash (fallback when no per-job timeout).",
      ),
    retention: z
      .object({
        errorDays: z
          .integer()
          .min(1)
          .describe(
            "Days of failures (and cancellations) a job keeps when it declares no `retention.error` of its own.",
          ),
        maxRows: z
          .integer()
          .min(1)
          .describe(
            "Ceiling on the rows one status of one job keeps under a DEFAULT rule. Bounds the framework's own defaults, a failure storm on a queue job in practice; a rule the job declares is never capped.",
          ),
      })
      .describe(
        "Defaults for job retention. How many successes a cron keeps is decided by how often it runs, per job, and is not configured here.",
      ),
    logMaxEntries: z
      .integer()
      .describe("Max log entries captured per execution."),
    stepResultMaxBytes: z
      .integer()
      .min(1)
      .describe(
        "Largest result one `step.run` may record, in bytes of UTF-8 JSON. A larger result throws inside the handler, so the run takes its retry path with the error on the row. Results live on the execution row, and a D1 row is finite.",
      ),
    stepsMaxBytes: z
      .integer()
      .min(1)
      .describe(
        "Largest `steps` record one execution may hold, every step's entry together, in bytes of UTF-8 JSON. A step that would grow it past this throws inside the handler, like an oversized result.",
      ),
    drainTimeout: z
      .integer()
      .describe(
        "Max time (ms) stop waits for in-flight jobs before aborting them. It has to fit in the 8 s `stop()` gives every hook, with room for the aborted runs to be recorded and for the hooks after: a longer value is shortened to what fits, with a warning at start.",
      ),
    directMaxConcurrency: z
      .integer()
      .min(1)
      .describe(
        "Max executions the direct (no-broker) dispatcher runs at once. A pushMany of thousands would otherwise start every handler in parallel and exhaust the database pool. Excess dispatches wait in memory; the outbox row stays the durability guarantee, so anything still queued when the process dies is re-dispatched by the next sweep.",
      ),
  }),
  default: {
    sweepCron: "*/15 * * * *",
    trimCron: "0 * * * *",
    sweepBatchSize: 200,
    maxRedispatch: 3,
    retryBackoffBase: 5_000,
    retryBackoffMax: 1_800_000,
    staleThreshold: 300_000,
    runTimeout: 1_800_000,
    retention: { errorDays: 30, maxRows: 1000 },
    logMaxEntries: 100,
    stepResultMaxBytes: 64 * 1024,
    stepsMaxBytes: 512 * 1024,
    drainTimeout: 5_000,
    directMaxConcurrency: 10,
  },
  serverOnly: true,
});

export type JobConfig = Infer<typeof jobConfig.schema>;

declare module "alepha" {
  interface State {
    [jobConfig.key]: JobConfig;
  }
}
