import { $inject, Alepha, isFileLike } from "alepha";
import { DateTimeProvider } from "alepha/datetime";
import { $logger } from "alepha/logger";
import {
  type ClientRequestOptions,
  type HttpAction,
  HttpClient,
  HttpError,
  type ServerRequestConfigEntry,
} from "alepha/server";

/**
 * Collects browser-side action calls made within a 10 ms window and
 * sends them as a single `POST /api/_batch` request.
 *
 * Key behaviors:
 * - Single call in the window → direct HTTP call (no batch overhead)
 * - Multiple calls → coalesced into one batch request
 * - Same action + same params/query/body → deduplicated, result shared
 * - Exceeding MAX_BATCH_SIZE → split into multiple batch calls
 * - Transport failure → all pending promises reject
 * - Each batched call runs `client:request:before` and `client:request:after`
 *   as a direct call does; calls the hook gives different headers never
 *   share a batch request, and each batch request carries its calls' headers
 */
export class BatchCollector {
  /**
   * The most entries one `POST /api/_batch` carries. The server route
   * refuses more than this same number.
   */
  public static readonly MAX_BATCH_SIZE = 20;

  protected readonly log = $logger();
  protected readonly httpClient = $inject(HttpClient);
  protected readonly alepha = $inject(Alepha);
  protected readonly dateTime = $inject(DateTimeProvider);

  protected pending: PendingBatchEntry[] = [];
  protected scheduled = false;

  /**
   * Add an action call to the batch. Returns the result when the batch resolves.
   */
  public add(entry: BatchEntry): Promise<any> {
    return new Promise((resolve, reject) => {
      const { signal } = entry;
      if (signal?.aborted) {
        reject(signal.reason);
        return;
      }

      const item: PendingBatchEntry = { entry, resolve, reject };
      if (signal) {
        // The batch request is shared, so one caller's signal never cancels
        // it: that caller's promise rejects, and its entry leaves the batch
        // when it has not been sent yet.
        const onAbort = () => {
          this.pending = this.pending.filter((it) => it !== item);
          reject(signal.reason);
        };
        signal.addEventListener("abort", onAbort, { once: true });
        item.resolve = (value) => {
          signal.removeEventListener("abort", onAbort);
          resolve(value);
        };
        item.reject = (reason) => {
          signal.removeEventListener("abort", onAbort);
          reject(reason);
        };
      }
      this.pending.push(item);

      if (!this.scheduled) {
        this.scheduled = true;
        setTimeout(() => {
          this.scheduled = false;
          this.flush().catch((err) => this.log.error(err));
        }, 10);
      }
    });
  }

  protected async flush(): Promise<void> {
    const batch = this.pending.splice(0);

    if (batch.length === 0) return;

    // Entries with a binary body (a FileLike or a Blob) can't survive
    // JSON-stringify, so they must bypass the batch endpoint and use their
    // direct (multipart) call instead.
    const binaryEntries: PendingBatchEntry[] = [];
    const remaining: PendingBatchEntry[] = [];
    for (const item of batch) {
      if (this.hasBinaryBody(item.entry.body)) {
        binaryEntries.push(item);
      } else {
        remaining.push(item);
      }
    }
    for (const item of binaryEntries) {
      void item.entry
        .directCall()
        .then((r) => item.resolve(r))
        .catch((e) => item.reject(e));
    }

    if (remaining.length === 0) return;

    // Single request: skip batching, call directly via follow
    if (remaining.length === 1) {
      const item = remaining[0];
      try {
        const result = await item.entry.directCall();
        item.resolve(result);
      } catch (error) {
        item.reject(error);
      }
      return;
    }

    // Each call runs the request hook a direct call would run, and the
    // calls are grouped by what it gave them: an app adding a header to
    // every call (a tenant, a till's cashier token) must find it on the
    // request its batched calls arrive by, or the server decides them for
    // someone else (Club #Q1381).
    const groups = new Map<string, BatchGroup>();
    for (const item of remaining) {
      const sent = await this.requestOf(item.entry);
      const key = JSON.stringify(sent);
      const group = groups.get(key);
      if (group) {
        group.items.push(item);
      } else {
        groups.set(key, { ...sent, items: [item] });
      }
    }

    await Promise.all([...groups.values()].map((group) => this.send(group)));
  }

  /**
   * What the `client:request:before` hook gives one call: its headers, the
   * hook's own and any it wrote on the request, and its `credentials`.
   */
  protected async requestOf(entry: BatchEntry): Promise<BatchRequest> {
    if (!entry.route) return { headers: {} };
    const headers: Record<string, string> = {};
    const request: RequestInit = {};
    await this.alepha.events.emit("client:request:before", {
      route: entry.route,
      config: {
        params: entry.params,
        query: entry.query,
        body: entry.body,
      } as ServerRequestConfigEntry,
      options: entry.options ?? {},
      headers,
      request,
    });
    const all: Record<string, string> = {
      ...Object.fromEntries(new Headers(request.headers).entries()),
      ...headers,
    };
    const sorted = Object.fromEntries(
      Object.entries(all).sort(([a], [b]) => a.localeCompare(b)),
    );
    return request.credentials
      ? { headers: sorted, credentials: request.credentials }
      : { headers: sorted };
  }

  /**
   * Send the calls of one group: one `POST /api/_batch` per chunk, with the
   * group's headers, and `client:request:after` for each call once settled.
   */
  protected async send(group: BatchGroup): Promise<void> {
    const batch = group.items;

    // Deduplicate: same action + same params → share result
    const { unique, indexMap } = this.dedupe(batch);

    // Split into chunks of MAX_BATCH_SIZE
    const chunks = this.chunk(unique, BatchCollector.MAX_BATCH_SIZE);

    const startedAt = this.dateTime.nowMillis();
    const statuses: Array<number | undefined> = [];

    try {
      const allResults = (
        await Promise.all(
          chunks.map((chunk) => {
            const actions = [...new Set(chunk.map((b) => b.entry.action))].join(
              ",",
            );

            return this.httpClient
              .fetch(`/api/_batch?actions=${actions}`, {
                method: "POST",
                ...(group.credentials
                  ? { credentials: group.credentials }
                  : {}),
                headers: {
                  ...group.headers,
                  "content-type": "application/json",
                },
                body: JSON.stringify(
                  chunk.map((b) => ({
                    action: b.entry.action,
                    params: b.entry.params,
                    query: b.entry.query,
                    body: b.entry.body,
                  })),
                ),
              })
              .then((res) => res.data as BatchResponse[]);
          }),
        )
      ).flat();

      for (const [i, result] of allResults.entries()) {
        statuses[i] = result.status;
      }

      // Distribute results back (including deduped slots). A failed entry
      // is reported the way a single call's failure is: one
      // `client:request:error` per distinct call, before its callers see it,
      // so an app's 401 handler (a redirect to sign-in) hears a batched read
      // too. It used to hear only single calls and transport failures.
      const failures = new Map<number, HttpError>();
      for (let i = 0; i < batch.length; i++) {
        const result = allResults[indexMap[i]];
        if (result.status >= 400) {
          // Rebuilt the way `HttpClient.responseError` rebuilds a single
          // request's error: the registered class by name, and the request
          // id in its data (#Q3104).
          const data: Record<string, any> = {
            ...result.errorData,
            status: result.status,
          };
          if (result.requestId) data.requestId = result.requestId;
          let error = failures.get(indexMap[i]);
          if (!error) {
            error = HttpError.fromJSON({
              name: result.name ?? HttpError.name,
              message:
                result.error ?? `${result.action} failed (${result.status})`,
              data,
            });
            failures.set(indexMap[i], error);
            await this.alepha.events.emit("client:request:error", { error });
          }
          batch[i].reject(error);
        } else {
          batch[i].resolve(result.data);
        }
      }
    } catch (error) {
      // Transport-level failure: reject all pending promises
      for (const item of batch) {
        item.reject(error);
      }
    } finally {
      // `client:request:after` closes each call's `client:request:before`,
      // as it does for a direct call: once per distinct call.
      const durationMs = this.dateTime.nowMillis() - startedAt;
      for (const [i, item] of unique.entries()) {
        if (!item.entry.route) continue;
        const status = statuses[i];
        await this.alepha.events.emit(
          "client:request:after",
          {
            route: item.entry.route,
            ...(status !== undefined ? { status } : {}),
            ok: status !== undefined && status < 400,
            durationMs,
          },
          { catch: true },
        );
      }
    }
  }

  protected dedupe(batch: PendingBatchEntry[]): {
    unique: PendingBatchEntry[];
    indexMap: number[];
  } {
    const seen = new Map<string, number>();
    const unique: PendingBatchEntry[] = [];
    const indexMap: number[] = [];

    for (const item of batch) {
      const key = `${item.entry.action}:${JSON.stringify({
        params: item.entry.params,
        query: item.entry.query,
        body: item.entry.body,
      })}`;

      const existing = seen.get(key);
      if (existing !== undefined) {
        indexMap.push(existing);
      } else {
        const idx = unique.length;
        seen.set(key, idx);
        unique.push(item);
        indexMap.push(idx);
      }
    }

    return { unique, indexMap };
  }

  protected hasBinaryBody(body: unknown): boolean {
    if (!body || typeof body !== "object") return false;
    for (const v of Object.values(body as Record<string, unknown>)) {
      // A Blob has no `name`, so `isFileLike` does not cover it.
      if (isFileLike(v)) return true;
      if (typeof Blob !== "undefined" && v instanceof Blob) return true;
    }
    return false;
  }

  protected chunk<T>(arr: T[], size: number): T[][] {
    const chunks: T[][] = [];
    for (let i = 0; i < arr.length; i += size) {
      chunks.push(arr.slice(i, i + size));
    }
    return chunks;
  }
}

// ---

export interface BatchEntry {
  action: string;
  params?: Record<string, any>;
  query?: Record<string, any>;
  body?: Record<string, any>;
  /**
   * The caller's abort signal: when it aborts, this call rejects with its
   * reason. The batch request the call shares is not cancelled.
   */
  signal?: AbortSignal;
  /**
   * The route a direct call would request, and the options it would hand
   * `client:request:before`: the batch runs the hook with them, so what it
   * adds travels with the batched call. Without one the hook is not run.
   */
  route?: HttpAction;
  options?: ClientRequestOptions;
  directCall: () => Promise<any>;
}

/** What the request hook gave a call, and so the batch request it joins. */
interface BatchRequest {
  headers: Record<string, string>;
  credentials?: RequestCredentials;
}

interface BatchGroup extends BatchRequest {
  items: PendingBatchEntry[];
}

interface PendingBatchEntry {
  entry: BatchEntry;
  resolve: (value: any) => void;
  reject: (reason: any) => void;
}

interface BatchResponse {
  action: string;
  status: number;
  data?: any;
  error?: string;
  name?: string;
  requestId?: string;
  errorData?: Record<string, any>;
}
