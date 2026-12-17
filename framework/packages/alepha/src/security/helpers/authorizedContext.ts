import type { Alepha } from "alepha";

/**
 * ALS overlay key marking the current async call frame as authorized by an
 * explicit security middleware (`$secure`, `$basicAuth`, or a custom auth
 * middleware calling {@link withAuthorizedContext}).
 *
 * Scoped strictly via `alepha.context.overlay` so it never leaks to sibling
 * entries in `/api/_batch` or outside the guarded call frame, and never
 * conflates passive `request.user` resolution with an authorization gate.
 */
export const AUTHORIZED_CONTEXT_KEY = "alepha.security.authorized";

/**
 * Mark `fn`'s async call frame as authorized for `security.open-write`.
 *
 * Custom authentication middlewares (e.g. machine-token or signed-request
 * guards that do not wrap `$secure`) should wrap their `next(...args)` call
 * with this helper so every route using them is recognized as authorized
 * without per-route rule opt-outs.
 */
export function withAuthorizedContext<R>(alepha: Alepha, fn: () => R): R {
  return alepha.context.overlay(AUTHORIZED_CONTEXT_KEY, true, fn);
}
