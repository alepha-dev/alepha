/**
 * How many entries an error's context keeps, and how long a key and a value
 * may be.
 */
export const SIGIL_CONTEXT_MAX_KEYS = 10;
export const SIGIL_CONTEXT_MAX_KEY = 64;
export const SIGIL_CONTEXT_MAX_VALUE = 128;

/**
 * The keys that travel: an id (`id`, `jobId`, `project_id`), a slug (`slug`,
 * `projectSlug`, `project_slug`), or one of a few words that name a state
 * rather than hold data. An allow list, not a deny list: a list of forbidden
 * names always misses one (`pass`, `csrf`, `ip`, `token`), and a log's data or
 * a route's params are whatever the app put there.
 */
const KEY =
  /^(?:id|slug|[A-Za-z][A-Za-z0-9]*(?:Id|_id|Slug|_slug)|status|kind|prompt|step)$/;

/**
 * Safe numeric telemetry keys emitted by runtime rules such as
 * `process.heap-growth` (`ServerMemoryProbe`) and `loop.blocked`
 * (`ServerEventLoopProbe`): kept only when the value is a
 * non-negative finite number (or its stringified form on sink re-scrubbing).
 */
const NUMERIC_KEY =
  /^(?:startHeapMb|endHeapMb|rssMb|heapUsedMb|windows|cpuMs)$/;
const NUMERIC_VALUE = /^\d+(?:\.\d+)?$/;

/**
 * An identifier: an id, a uuid, a slug, a status. No space, so no sentence;
 * no `@`, so no email; no `/`, `?`, `=` or `&`, so no path or URL.
 */
const VALUE = /^[\w.:+-]+$/;

/**
 * The context a logged error carries beside its message (#Q4748): the log's
 * data, scrubbed down to identifiers.
 *
 * A log line's message is what an error is fingerprinted on, so it stays
 * stable (`Agent job work-quest failed`), and what tells one run from
 * another (the job id, its project) travels here instead. Only the top
 * level of a plain object is read, and only identifiers are kept:
 *
 * - under an id's key (`id`, `jobId`, `project_id`), a slug's key (`slug`,
 *   `projectSlug`, `project_slug`), or `status`, `kind`, `prompt` or `step`,
 *   and under nothing else: a `reason`, an `ip`, a `token` or a `pass` stays
 *   in the log whatever its value looks like;
 * - a finite number or a boolean, as text, or a string of identifier
 *   characters at most {@link SIGIL_CONTEXT_MAX_VALUE} long: no space, `@`,
 *   `/`, `?`, `=` or `&`.
 *
 * At most {@link SIGIL_CONTEXT_MAX_KEYS} entries, in the data's order.
 * `undefined` when nothing is left. The sink applies it again: a sender
 * holding the token is trusted no further than that.
 */
export const sigilErrorContext = (
  data: unknown,
): Record<string, string> | undefined => {
  if (typeof data !== "object" || data === null || Array.isArray(data)) {
    return undefined;
  }
  if (data instanceof Error) return undefined;
  const out: Record<string, string> = {};
  let kept = 0;
  for (const [key, value] of Object.entries(data)) {
    if (kept >= SIGIL_CONTEXT_MAX_KEYS) break;
    if (key.length > SIGIL_CONTEXT_MAX_KEY) continue;
    const isNumericOnly = NUMERIC_KEY.test(key);
    if (!isNumericOnly && !KEY.test(key)) continue;
    const text =
      typeof value === "number"
        ? Number.isFinite(value)
          ? String(value)
          : undefined
        : typeof value === "boolean"
          ? isNumericOnly
            ? undefined
            : String(value)
          : typeof value === "string"
            ? value
            : undefined;
    if (!text || text.length > SIGIL_CONTEXT_MAX_VALUE) {
      continue;
    }
    if (isNumericOnly ? !NUMERIC_VALUE.test(text) : !VALUE.test(text)) {
      continue;
    }
    out[key] = text;
    kept += 1;
  }
  return kept > 0 ? out : undefined;
};
