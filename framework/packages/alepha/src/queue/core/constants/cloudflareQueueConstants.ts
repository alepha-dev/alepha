/**
 * Default queue binding name used in wrangler configuration.
 */
export const QUEUE_DEFAULT_BINDING = "JOBS_QUEUE";

/**
 * How many times Cloudflare redelivers a message before routing it to the
 * consumer's dead-letter queue. Matches Cloudflare's own default.
 */
export const QUEUE_DEFAULT_MAX_RETRIES = 3;

/**
 * Maximum number of messages Cloudflare accepts in a single `sendBatch` call.
 */
export const QUEUE_MAX_BATCH_SIZE = 100;

/**
 * Longest delay Cloudflare Queues accepts on a send, in seconds (12 hours).
 * Anything longer is clamped and the outbox sweep carries the remainder.
 */
export const QUEUE_MAX_DELAY_SECONDS = 43_200;
