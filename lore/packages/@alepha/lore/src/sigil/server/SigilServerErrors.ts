import { $hook, $inject, Alepha } from "alepha";
// Type-only, and deliberately so: it loads the module augmentation that
// declares `job:error` without pulling the jobs runtime into an app that has
// none. The hook simply never fires there.
import type {} from "alepha/api/jobs";

import type { SigilViolation } from "../shared/schemas/sigilViolation.ts";
import {
  SIGIL_CONTEXT_MAX_KEYS,
  sigilErrorContext,
} from "../shared/sigilErrorContext.ts";
import { sigilScrubUrl } from "../shared/sigilScrubUrl.ts";
import { SigilSinkProvider } from "./SigilSinkProvider.ts";

/**
 * Feeds server-side failures into the same pipeline as the browser's, tagged
 * `origin: "server"`.
 *
 * Handed to the sink provider rather than sent directly, so a server-side crash
 * loop is aggregated by fingerprint exactly like a client one — which is the
 * case that matters most, since a failing endpoint can produce thousands of
 * identical errors a minute.
 *
 * Four sources, all Alepha's own events rather than a process-level trap:
 * `server:request:error` for requests, `job:error` for background work,
 * `runtime:rule:violated` for a runtime rule crossed, and `log:entry`
 * for every entry logged at error level, so a failure the code caught, logged
 * and carried on from still reaches Lore. Staying inside the framework's
 * events is what keeps this reportable — an `uncaughtException` handler would
 * fire for anything in the process, including things no app author can act
 * on.
 *
 * One failure is one report, whichever hooks see it: every `Error` ingested
 * is remembered, so the 5xx that `server:request:error` reports and the "Request
 * has failed" line the server logs for it arrive once.
 */
export class SigilServerErrors {
  protected readonly alepha = $inject(Alepha);
  protected readonly sink = $inject(SigilSinkProvider);

  /**
   * Context key marking code that runs inside an ingest, so an error it logs
   * is not fed back into the sink it came from.
   */
  protected static readonly INGESTING = "sigil.server.ingesting";

  /**
   * Where the server keeps the route pattern of the request being served
   * (`ServerRouterProvider.ROUTE_KEY`). Spelled out rather than imported:
   * hosts run this sigil on their own `alepha`, and one older than the key
   * simply reports no route.
   */
  protected static readonly ROUTE_KEY = "alepha.server.route";

  /**
   * Where the server keeps the active `ServerRequest` (`alepha.http.request`).
   * Read via `alepha.store.getUntracked` so reading route params during an
   * error log never marks an SSR page render personal (#E78, #Q4942).
   */
  protected static readonly REQUEST_KEY = "alepha.http.request";

  /**
   * How many causes deep a report follows `error.cause`, and how much of the
   * stack the chain may take: a cause chain is short in practice, and a
   * cyclic or runaway one must not crowd the frames out.
   */
  protected static readonly MAX_CAUSES = 5;
  protected static readonly MAX_CAUSE_CHARS = 1024;

  /**
   * The `Error`s already reported, by identity. Weak, so a report never keeps
   * an error alive.
   */
  protected readonly reported = new WeakSet<object>();

  protected readonly onError = $hook({
    on: "server:request:error",
    handler: async ({ route, request, error }) => {
      if (!this.isCrash(error)) return;
      if (!this.claim(error)) return;

      const routePattern = this.routePatternOf(route, request);
      await this.ingest({
        ...this.toError(error, route?.path ?? ""),
        ...(routePattern ? { route: routePattern } : {}),
        ...this.requestIdOf(request?.requestId),
        ...this.contextOf(undefined, request?.params),
      });
    },
  });

  /**
   * An entry logged at error level.
   *
   * A log is how a best-effort step reports that it failed and was
   * swallowed: no request fails and no job throws, so without this nothing
   * reaches Lore. Warnings and below stay out, which is why an expected
   * condition logs at `warn`.
   */
  protected readonly onLog = $hook({
    on: "log:entry",
    handler: async ({ entry }) => {
      if (entry.level !== "ERROR") return;
      if (this.alepha.context.get(SigilServerErrors.INGESTING)) return;

      // The route the request was on, when this was logged during one: a
      // logged error's stack often ends at an async boundary, and the route
      // is what says which page or action asked (#Q3760).
      const route = this.alepha.context.get<string>(
        SigilServerErrors.ROUTE_KEY,
      );
      const sourceUrl = route
        ? `log:${entry.module} ${route}`
        : `log:${entry.module}`;
      // During a request, the context id is the request id the client is
      // handed (`ServerRequestParser.getRequestId`), so a logged failure is
      // tied to the browser's report of the same request (#Q4404). Outside
      // one it names no request, and is left out.
      const requestId = this.requestIdOf(
        route ? this.alepha.context.get<string>("context") : undefined,
      );
      const error = this.errorOf(entry.data);
      // What it was logged with and safe matched route params, beside the
      // message rather than in it (#Q4748, #Q4942): `Agent job work-quest
      // failed` and `Page loader has failed` stay one group, and the newest
      // report still names the job, project, or slug.
      const context = this.contextOf(
        entry.data,
        route ? this.requestParamsOf() : undefined,
      );
      if (!error) {
        const message = String(entry.message ?? "").slice(0, 2000);
        await this.ingest({
          name: "Error",
          message,
          // No stack to fingerprint on: the message stands in for the throw
          // site, so two different messages are two errors, and a message
          // logged again bumps its own count (#Q4329). An empty stack put
          // every message-only log in one group.
          stack: message,
          sourceUrl: sigilScrubUrl(sourceUrl),
          origin: "server" as const,
          ...requestId,
          ...context,
        });
        return;
      }
      if (!this.isCrash(error)) return;
      if (!this.claim(error)) return;

      await this.ingest({
        ...this.toError(error, sourceUrl, String(entry.message ?? "")),
        ...requestId,
        ...context,
      });
    },
  });

  /**
   * A background job that threw.
   *
   * Worth reporting for a reason requests are not: nobody is watching. A failed
   * request produces a bad response somebody notices; a cron that has been
   * failing every night for a week produces silence, and the first sign is the
   * work not having been done.
   *
   * No status to filter on — a job either completed or it did not.
   */
  protected readonly onJobError = $hook({
    on: "job:error",
    handler: async ({ name, error }) => {
      if (!this.claim(error)) return;

      await this.ingest(this.toError(error, `job:${name}`));
    },
  });

  /**
   * A runtime rule crossed (`runtime:rule:violated`): a slow statement, a
   * query run in a loop, a slow request. Sent as an error, so it reaches the
   * same inbox, and set apart from a crash by its `violation` field, which
   * carries the measure against the limit.
   *
   * Grouped by `action`, `<rule> <METHOD route> <op table>`, never by its
   * stack: a production stack is minified, and two call sites of one rule on
   * one route are one problem. The stack still travels, for reading.
   *
   * The framework's own `warn` for the same violation is never ingested:
   * only entries logged at error level are.
   *
   * Listened to by name: an `alepha` older than the event never fires it,
   * and this hook simply never runs there.
   */
  protected readonly onViolation = $hook({
    on: "runtime:rule:violated",
    handler: async (violation) => {
      if (this.alepha.isBrowser()) return;
      const route = violation.route
        ? `${violation.method ? `${violation.method} ` : ""}${violation.route}`
        : "";
      const context = violation.context ?? {};
      const statement = [context.op, context.table]
        .filter((part) => typeof part === "string" && part)
        .join(" ");
      const target =
        !statement && typeof context.target === "string" && context.target
          ? context.target
          : "";
      const action = [violation.rule, route, statement || target]
        .filter(Boolean)
        .join(" ");
      await this.ingest({
        name: `RuntimeViolation: ${violation.rule}`.slice(0, 200),
        message: this.formatViolationMessage(violation).slice(0, 2000),
        stack: String(violation.stack ?? "").slice(0, 4096),
        sourceUrl: sigilScrubUrl(
          route ? `rule:${violation.rule} ${route}` : `rule:${violation.rule}`,
        ),
        origin: "server" as const,
        action: action.slice(0, 200),
        // With no route, a violation may still name its suspects (a blocked
        // event loop, several requests in flight): the context allowlist
        // would drop them, and `route` is what a reader reads.
        ...(route
          ? { route: route.slice(0, 600) }
          : typeof context.suspects === "string" && context.suspects
            ? { route: context.suspects.slice(0, 600) }
            : {}),
        ...this.requestIdOf(
          route ? this.alepha.context.get<string>("context") : undefined,
        ),
        ...this.contextOf(context),
        violation: {
          rule: violation.rule.slice(0, 100),
          measured: violation.measured,
          limit: violation.limit,
          unit: violation.unit.slice(0, 20),
          coldStart: violation.coldStart,
        },
      });
    },
  });

  /**
   * Format a runtime rule violation's message: full-table reads carry
   * `limit: 0` as a structural sentinel, so explain the missing where/limit
   * instead of printing "0 rows over the limit of 0 rows".
   */
  protected formatViolationMessage(violation: {
    rule: string;
    measured: number;
    limit: number;
    unit: string;
    coldStart: boolean;
    below?: boolean;
    context?: Record<string, unknown>;
  }): string {
    const suffix = violation.coldStart ? " (cold start)" : "";
    if (
      violation.rule === "db.unbounded-read" &&
      (violation.context?.kind === "full-table" || violation.limit === 0)
    ) {
      return `full-table read without where or limit (${violation.measured} ${violation.unit})${suffix}`;
    }
    const relation = violation.below
      ? "under the minimum of"
      : "over the limit of";
    const base = `${violation.measured} ${violation.unit} ${relation} ${violation.limit} ${violation.unit}`;
    if (violation.rule === "process.heap-growth") {
      const detail = this.formatHeapGrowthDetail(violation.context);
      if (detail) {
        return `${base} (${detail})${suffix}`;
      }
    }
    if (violation.rule === "db.stalled") {
      const { statements, oldest, oldestAt } = violation.context ?? {};
      if (typeof statements === "number" && typeof oldest === "string") {
        const where = typeof oldestAt === "string" ? ` ${oldestAt}` : "";
        return `${base} (${statements} statements held up at once, the oldest: ${oldest}${where})${suffix}`;
      }
    }
    return `${base}${suffix}`;
  }

  /**
   * Formats heap/RSS readings from `ServerMemoryProbe` context for
   * `process.heap-growth` violation messages (#Q5688).
   */
  protected formatHeapGrowthDetail(
    context: Record<string, unknown> | undefined,
  ): string | undefined {
    if (!context) return undefined;
    const num = (value: unknown): number | undefined =>
      typeof value === "number" && Number.isFinite(value) ? value : undefined;

    const startHeapMb = num(context.startHeapMb);
    const endHeapMb = num(context.endHeapMb);
    const rssMb = num(context.rssMb);
    const heapUsedMb = num(context.heapUsedMb);
    const windows = num(context.windows);

    const parts: string[] = [];
    if (startHeapMb !== undefined && endHeapMb !== undefined) {
      parts.push(`heap ${startHeapMb} -> ${endHeapMb} MB`);
      if (rssMb !== undefined) parts.push(`RSS ${rssMb} MB`);
      if (windows !== undefined) parts.push(`${windows} windows`);
    } else {
      if (rssMb !== undefined) parts.push(`RSS ${rssMb} MB`);
      if (heapUsedMb !== undefined) parts.push(`heap ${heapUsedMb} MB`);
    }
    return parts.length > 0 ? parts.join(", ") : undefined;
  }

  /**
   * Record `error` as reported, and say whether it was new.
   *
   * Anything that is not an object cannot be remembered, and is always new.
   */
  protected claim(error: unknown): boolean {
    if (typeof error !== "object" || error === null) return true;
    if (this.reported.has(error)) return false;
    this.reported.add(error);
    return true;
  }

  /**
   * The `Error` a log entry carries: its data, or its data's `error` field,
   * which is how `log.error("message", { error })` passes one.
   */
  protected errorOf(data: unknown): Error | undefined {
    if (data instanceof Error) return data;
    const nested = (data as { error?: unknown } | undefined)?.error;
    return nested instanceof Error ? nested : undefined;
  }

  /**
   * Matched route params of the request currently being served, read without
   * tracking so an error logged during SSR never marks the page render
   * personal (#E78, #Q4942). Tolerates older `alepha` hosts that lack
   * `getUntracked` by falling back to `context.get`.
   */
  protected requestParamsOf(): unknown {
    const store = this.alepha.store as
      | { getUntracked?: (key: string) => unknown }
      | undefined;
    const request =
      typeof store?.getUntracked === "function"
        ? store.getUntracked(SigilServerErrors.REQUEST_KEY)
        : this.alepha.context.get(SigilServerErrors.REQUEST_KEY);
    return (request as { params?: unknown } | undefined)?.params;
  }

  /**
   * `{ context }` when the log's data or the request's route params hold safe
   * identifiers to report (`sigilErrorContext`), and nothing otherwise.
   * Explicit `data` entries take precedence over colliding route params, and
   * the merged record stays capped at {@link SIGIL_CONTEXT_MAX_KEYS}. Never
   * part of the fingerprint: the name and the stack (or the message standing
   * in for it) are.
   */
  protected contextOf(
    data: unknown,
    routeParams?: unknown,
  ): { context?: Record<string, string> } {
    const fromData = sigilErrorContext(data);
    const fromParams = sigilErrorContext(routeParams);
    if (!fromData && !fromParams) return {};
    if (!fromParams) return { context: fromData };
    if (!fromData) return { context: fromParams };

    const merged: Record<string, string> = { ...fromData };
    let count = Object.keys(merged).length;
    for (const [key, value] of Object.entries(fromParams)) {
      if (count >= SIGIL_CONTEXT_MAX_KEYS) break;
      if (Object.hasOwn(merged, key)) continue;
      merged[key] = value;
      count += 1;
    }
    return { context: merged };
  }

  /**
   * Method + scrubbed route pattern for a request error (`GET /api/items/:id`),
   * used to distinguish shared-helper crashes such as `SCHEMA_VALIDATION` across
   * unrelated routes without embedding concrete URL ids (#Q5497).
   */
  protected routePatternOf(
    route?: { method?: string; path?: string },
    request?: { method?: string; url?: URL | string },
  ): string | undefined {
    if (!route?.path) return undefined;
    const reqPath =
      typeof request?.url === "string" ? request.url : request?.url?.pathname;
    const isBatchEnvelope =
      typeof reqPath === "string" &&
      reqPath.endsWith("/_batch") &&
      !route.path.endsWith("/_batch");
    const method =
      route.method ?? (isBatchEnvelope ? undefined : request?.method);
    const raw = method ? `${method} ${route.path}` : route.path;
    return sigilScrubUrl(raw).slice(0, 600);
  }

  /**
   * `{ requestId }` when there is one to report, capped as the envelope
   * requires, and nothing otherwise.
   */
  protected requestIdOf(requestId: unknown): { requestId?: string } {
    return typeof requestId === "string" && requestId
      ? { requestId: requestId.slice(0, 128) }
      : {};
  }

  /**
   * Hand one error to the sink, marked so that anything logged at error level
   * while it runs (a flush that fails, say) is not reported back into it.
   */
  protected ingest(
    error: ReturnType<SigilServerErrors["toError"]> & {
      requestId?: string;
      context?: Record<string, string>;
      action?: string;
      route?: string;
      violation?: SigilViolation;
    },
  ) {
    return this.alepha.context.nest(async () => {
      this.alepha.context.set(SigilServerErrors.INGESTING, true);
      await this.sink.ingest({ errors: [error] });
    });
  }

  /**
   * Whether this is a fault rather than a refusal.
   *
   * **Every 4xx is dropped.** They are the app working: 400 is bad input, 404
   * is a path that does not exist, 401 and 403 are a logged-out or
   * under-privileged visitor, 409 is a conflict the caller has to resolve. On
   * anything reachable from the internet these arrive constantly — a scanner
   * alone produces hundreds of 404s a day — and a crash inbox that lists them
   * is an inbox nobody opens, which costs the 5xx sitting underneath.
   *
   * Kept: 5xx, and anything with no status at all. A missing status means the
   * error never reached the point of becoming a response, which is the
   * definition of a crash.
   *
   * **The lifecycle's own 503 is dropped too** (`ServerNotReadyError`): the
   * answer to a request before the app is ready, or to `/readyz` while it
   * stops. A health probe polling a starting app meets it at every deploy, by
   * design (#Q5330). A 503 the app throws itself is still a crash.
   *
   * Someone who wants to know how many 404s a route serves wants request
   * analytics. That is a different product and deliberately not this one.
   */
  /**
   * This server's own not-ready 503 (`ServerNotReadyError`), read by name
   * rather than by class so an `alepha` older than the class still loads
   * this module. Only while this app is not ready or stopping: an upstream
   * server's one, rebuilt by `HttpClient` and re-thrown by a ready app, is a
   * real failure.
   */
  protected isLifecycleRefusal(error: unknown): boolean {
    if (
      (error as { name?: unknown } | undefined)?.name !== "SERVER_NOT_READY"
    ) {
      return false;
    }
    return !this.alepha.isReady() || this.alepha.isStopping?.() === true;
  }

  protected isCrash(error: unknown): boolean {
    if (this.isLifecycleRefusal(error)) return false;
    const status = (error as { status?: number } | undefined)?.status;
    if (typeof status !== "number") return true;
    return status >= 500;
  }

  /**
   * `sourceUrl` is scrubbed for the same reason it is on the browser side, even
   * though what reaches it today — a route pattern like `/users/:id`, or
   * `job:<name>` — carries nothing. The invariant worth holding is that every
   * `sourceUrl` in an envelope has been through {@link sigilScrubUrl}; leaving
   * one path exempt because its current caller happens to be safe is how the
   * exemption outlives the reason for it.
   */
  /**
   * The report for one error.
   *
   * `logged` is the message of the log line that carried it, kept in front
   * of the error's own (`SSR rendering error: Query select has failed`):
   * the line says what was being done, the error what went wrong.
   *
   * The cause chain is appended to the stack, one `Caused by: name: message`
   * line per level, after the frames (#Q3760). A wrapper such as `DbError`
   * says a query failed; its cause says why (no such column, too many
   * variables), and dropping it left reports nobody could triage.
   *
   * ⚠️ **Fingerprints do not move.** A fingerprint is the error's name and
   * its first `at` frame (`sigilFingerprintSource`); the chain comes
   * after every frame and the logged message goes into `message`, so an
   * existing group keeps collecting the same error. Another cause under the
   * same wrapper and frame stays in that group too, by choice: it is the same
   * call failing, and splitting a long-standing group on a driver's wording
   * would lose its history. The cause is on each report, which is where
   * triage reads it.
   *
   * Every field stays capped as the envelope requires: the chain takes at
   * most `MAX_CAUSE_CHARS` of the stack's 4096, the frames the rest.
   */
  protected toError(
    error: Error | undefined,
    sourceUrl: string,
    logged?: string,
  ) {
    const own = String(error?.message ?? "");
    const message = logged && logged !== own ? `${logged}: ${own}` : own;
    const causes = this.causeChain(error).slice(
      0,
      SigilServerErrors.MAX_CAUSE_CHARS,
    );
    const frames = String(error?.stack ?? "").slice(0, 4096 - causes.length);
    return {
      name: error?.name ?? "Error",
      message: message.slice(0, 2000),
      stack: `${frames}${causes}`,
      sourceUrl: sigilScrubUrl(sourceUrl),
      origin: "server" as const,
    };
  }

  /**
   * `error.cause`, level by level, as `\nCaused by: name: message` lines.
   * Stops at `MAX_CAUSES`, at a cause seen before (a cycle), and at
   * anything that is not an object; a non-`Error` cause is printed as text.
   */
  protected causeChain(error: Error | undefined): string {
    let out = "";
    const seen = new Set<unknown>([error]);
    let cause = (error as { cause?: unknown } | undefined)?.cause;
    for (
      let depth = 0;
      depth < SigilServerErrors.MAX_CAUSES && cause != null && !seen.has(cause);
      depth++
    ) {
      seen.add(cause);
      if (typeof cause === "object") {
        const { name, message } = cause as {
          name?: unknown;
          message?: unknown;
        };
        out += `\nCaused by: ${this.text(name) || "Error"}: ${this.text(message)}`;
        cause = (cause as { cause?: unknown }).cause;
      } else {
        out += `\nCaused by: ${this.text(cause)}`;
        break;
      }
    }
    return out;
  }

  /**
   * A primitive as text, and nothing for anything else: a cause's `name`
   * or `message` is a string in practice, and an object there would print
   * as `[object Object]`, which says nothing.
   */
  protected text(value: unknown): string {
    return typeof value === "string" ||
      typeof value === "number" ||
      typeof value === "boolean" ||
      typeof value === "bigint"
      ? String(value)
      : "";
  }
}
