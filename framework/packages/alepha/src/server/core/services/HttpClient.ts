import {
  $inject,
  $store,
  Alepha,
  AlephaError,
  type FileLike,
  type Infer,
  isFileLike,
  RuntimeRulesProvider,
  TimeoutError,
  type ZObject,
  type ZType,
  z,
} from "alepha";
import { $cache } from "alepha/cache";
import { DateTimeProvider, type DurationLike } from "alepha/datetime";
import { $logger } from "alepha/logger";
import { Tracer } from "alepha/tracing";

import {
  type HttpClientOptions,
  httpClientOptions,
} from "../atoms/httpClientOptions.ts";
import { HttpError } from "../errors/HttpError.ts";
import { isMultipart } from "../helpers/isMultipart.ts";
import type {
  ServerRequestConfigEntry,
  TRequestBody,
  TResponseBody,
} from "../interfaces/ServerRequest.ts";
import type { ClientRequestOptions } from "../primitives/$action.ts";
import { errorSchema } from "../schemas/errorSchema.ts";
import { LogRedaction } from "./LogRedaction.ts";

export { type HttpClientOptions, httpClientOptions };

export class HttpClient {
  protected static readonly ROUTE_TEMPLATE_KEY = "alepha.http.routeTemplate";

  protected readonly log = $logger();
  protected readonly alepha = $inject(Alepha);
  protected readonly dateTime = $inject(DateTimeProvider);
  protected readonly redaction = $inject(LogRedaction);
  protected readonly tracer = $inject(Tracer);
  protected readonly runtimeRules = $inject(RuntimeRulesProvider);
  protected readonly settings = $store(httpClientOptions);

  public readonly cache = $cache<HttpClientCache>({
    provider: "memory",
    name: "http:client",
    rules: {
      "cache.low-hit-rate": {
        enabled: false,
        reason:
          "L1 HTTP response cache is probed on every fetch including uncached requests",
      },
    },
  });

  protected readonly pendingRequests: HttpClientPendingRequests = {};

  public async fetchAction(args: FetchActionArgs): Promise<FetchResponse> {
    const route = args.action; // our link to fetch
    const options = args.options ?? {}; // fetch standard options, cache, etc.
    const config = args.config ?? {}; // params, query, body, etc.
    const host = args.host ?? ""; // remote host, e.g. "https://api.example.com" or empty (for browser)

    const request: RequestInit = {
      ...options.request,
    };

    const method = route.method;
    const headers: Record<string, string> = {};
    const url = this.url(host, route, config);

    await this.alepha.events.emit("client:request:before", {
      route,
      config,
      options,
      headers,
      request,
    });

    request.method ??= method;

    await this.body(request, headers, route, config);

    request.headers = {
      ...config.headers,
      ...Object.fromEntries(new Headers(request.headers).entries()),
      ...headers,
    };

    // `client:request:after` closes what `client:request:before` opened,
    // whatever the outcome: a debugging trail sees every named call end.
    const startedAt = this.dateTime.nowMillis();
    let status: number | undefined;
    try {
      const response = await this.alepha.context.overlay(
        HttpClient.ROUTE_TEMPLATE_KEY,
        route.path,
        () =>
          this.fetch(url, {
            ...request,
            schema: route.schema,
            ...options,
            // The default outbound timeout is for third parties. An action of the
            // app is bounded server-side by its own deadline, and a client-side cut
            // would abandon a long action the server is still running.
            timeout: options.timeout ?? false,
          }),
      );
      status = response.status;
      return response;
    } catch (error) {
      const failed = (error as { status?: unknown } | undefined)?.status;
      status = typeof failed === "number" ? failed : undefined;
      throw error;
    } finally {
      await this.alepha.events.emit(
        "client:request:after",
        {
          route,
          ...(status !== undefined ? { status } : {}),
          ok: status !== undefined && status < 400,
          durationMs: this.dateTime.nowMillis() - startedAt,
        },
        { catch: true },
      );
    }
  }

  /**
   * Open a streamed response for `args.action`: same URL, headers, body and
   * `client:request:before` hook as {@link fetchAction}, but the body is
   * left unread, for an `$sse` stream to consume as it arrives.
   *
   * A 4xx/5xx is decoded and thrown as {@link fetchAction} does, so a
   * refusal before the stream opens (a 401, a 429) is the caller's typed
   * error. No timeout applies: a stream lasts as long as it lasts, and
   * `options.request.signal` ends it.
   */
  public async fetchStream(args: FetchActionArgs): Promise<Response> {
    const route = args.action;
    const options = args.options ?? {};
    const config = args.config ?? {};
    const request: TransportRequestInit = {
      ...options.request,
      ...(options.unix ? { unix: options.unix } : {}),
    };
    const headers: Record<string, string> = {
      accept: "text/event-stream",
    };
    const url = this.url(args.host ?? "", route, config);

    await this.alepha.events.emit("client:request:before", {
      route,
      config,
      options,
      headers,
      request,
    });

    request.method ??= route.method;
    await this.body(request, headers, route, config);
    request.headers = {
      ...config.headers,
      ...Object.fromEntries(new Headers(request.headers).entries()),
      ...headers,
    };

    const response = await this.alepha.context.overlay(
      HttpClient.ROUTE_TEMPLATE_KEY,
      route.path,
      () => this.invokeTransport(url, this.withTraceparent(request)),
    );
    if (!response.ok) {
      throw await this.responseError(
        response,
        response.headers.get("content-type") ?? "",
        {
          method: request.method,
          url,
        },
      );
    }
    return response;
  }

  /**
   * Fetch `url`, decoding the response with `request.schema` when given.
   *
   * On the server the call runs under the ambient signal
   * (`alepha.context.signal`), composed with `request.signal` when one is
   * passed, so a request whose client left stops the calls it made. An
   * aborted call rejects with the signal's reason. A deduplicated GET is
   * shared between its callers and aborted only when the last one left.
   * In the browser only an explicit `signal` applies.
   *
   * `request.timeout` bounds the call, headers and body: past it, the call
   * rejects with a `TimeoutError` and the fetch is aborted. On the server it
   * defaults to the `httpClientOptions` atom's 30 seconds; `false` or `0`
   * disables it. In the browser there is no default.
   */
  public async fetch<T extends ZType = ZType, TRaw extends boolean = false>(
    url: string,
    request: RequestInitWithOptions<T> & { raw?: TRaw } = {}, // standard options
  ): Promise<
    FetchResponse<
      [TRaw] extends [true]
        ? [TRaw] extends [never]
          ? Infer<T>
          : Response
        : Infer<T>
    >
  > {
    const timeout = this.timeoutOf(request.timeout);
    if (timeout === undefined) {
      return (await this.fetchUnbounded(url, request)) as any;
    }

    if (request.raw) {
      const streaming = this.createStreamingTimeout(
        timeout,
        request.signal ?? undefined,
      );
      try {
        const result = await streaming.race(() =>
          this.fetchUnbounded(
            url,
            {
              ...request,
              signal: streaming.signal,
            },
            streaming.wrapResponse,
          ),
        );
        return result as any;
      } catch (error) {
        streaming.clear();
        throw streaming.errorOf(error);
      }
    }

    // The deadline's signal, passed explicitly: in the browser there is no
    // ambient signal to carry it.
    return (await this.dateTime.deadline(
      (signal) =>
        this.fetchUnbounded(url, {
          ...request,
          signal: request.signal
            ? AbortSignal.any([request.signal, signal])
            : signal,
        }),
      timeout,
    )) as any;
  }

  /**
   * Fetch `url` and return the raw `Response` without parsing its body or
   * throwing on 4xx/5xx statuses.
   *
   * Still applies timeout (staying armed through body streaming until the body
   * ends or is cancelled), ambient cancellation, tracing, retries, `unix`
   * socket transport, and `MemoryHttpClient` interception. Never caches or
   * deduplicates, because a raw `Response` body stream can only be consumed
   * once.
   */
  public async fetchRaw(
    url: string,
    request: RequestInitWithOptions = {},
  ): Promise<Response> {
    const timeout = this.timeoutOf(request.timeout);
    if (timeout === undefined) {
      return this.fetchRawUnbounded(url, request);
    }

    const streaming = this.createStreamingTimeout(
      timeout,
      request.signal ?? undefined,
    );
    try {
      const response = await streaming.race(() =>
        this.fetchRawUnbounded(url, {
          ...request,
          signal: streaming.signal,
        }),
      );
      return streaming.wrapResponse(response);
    } catch (error) {
      streaming.clear();
      throw streaming.errorOf(error);
    }
  }

  /**
   * Create a timeout that remains armed after response headers arrive so raw
   * and streaming response bodies (`fetchRaw`, `fetch(..., { raw: true })`)
   * stay bounded until the body finishes, errors, or is cancelled.
   */
  protected createStreamingTimeout(
    duration: DurationLike,
    explicitSignal?: AbortSignal,
  ): {
    signal: AbortSignal | undefined;
    clear: () => void;
    errorOf: (error: unknown) => unknown;
    race: <T>(fn: () => Promise<T>) => Promise<T>;
    wrapResponse: (response: Response) => Response;
  } {
    const ms = this.dateTime.duration(duration).asMilliseconds();
    if (!(ms > 0)) {
      return {
        signal: explicitSignal,
        clear: () => {},
        errorOf: (error) => error,
        race: (fn) => fn(),
        wrapResponse: (response) => response,
      };
    }

    const controller = new AbortController();
    const timer = this.dateTime.createTimeout(
      () => controller.abort(new TimeoutError({ timeout: ms })),
      ms,
      undefined,
      { unref: true },
    );

    let cleared = false;
    const clear = () => {
      if (cleared) {
        return;
      }
      cleared = true;
      this.dateTime.clearTimeout(timer);
      explicitSignal?.removeEventListener("abort", clear);
    };

    if (explicitSignal) {
      if (explicitSignal.aborted) {
        clear();
      } else {
        explicitSignal.addEventListener("abort", clear, { once: true });
      }
    }

    const signal = explicitSignal
      ? AbortSignal.any([explicitSignal, controller.signal])
      : controller.signal;

    const errorOf = (error: unknown) =>
      controller.signal.aborted ? controller.signal.reason : error;

    const race = <T>(fn: () => Promise<T>): Promise<T> =>
      new Promise<T>((resolve, reject) => {
        const onAbort = () => reject(controller.signal.reason);
        if (controller.signal.aborted) {
          onAbort();
          return;
        }
        controller.signal.addEventListener("abort", onAbort, { once: true });
        Promise.resolve()
          .then(fn)
          .then(
            (value) => {
              controller.signal.removeEventListener("abort", onAbort);
              resolve(value);
            },
            (error) => {
              controller.signal.removeEventListener("abort", onAbort);
              reject(errorOf(error));
            },
          );
      });

    const wrapResponse = (response: Response): Response => {
      if (!response.body) {
        clear();
        return response;
      }
      if (controller.signal.aborted) {
        response.body.cancel(controller.signal.reason).catch(() => undefined);
        clear();
        throw controller.signal.reason;
      }

      const reader = response.body.getReader();
      let streamClosed = false;
      let onBodyAbort: (() => void) | undefined;

      const finish = () => {
        if (streamClosed) {
          return;
        }
        streamClosed = true;
        if (onBodyAbort) {
          controller.signal.removeEventListener("abort", onBodyAbort);
        }
        clear();
      };

      const wrappedBody = new ReadableStream<Uint8Array>({
        start(streamController) {
          onBodyAbort = () => {
            if (streamClosed) {
              return;
            }
            const reason = controller.signal.reason;
            finish();
            streamController.error(reason);
            reader.cancel(reason).catch(() => undefined);
          };
          if (controller.signal.aborted) {
            onBodyAbort();
            return;
          }
          controller.signal.addEventListener("abort", onBodyAbort, {
            once: true,
          });
        },
        async pull(streamController) {
          if (controller.signal.aborted) {
            const reason = controller.signal.reason;
            finish();
            streamController.error(reason);
            reader.cancel(reason).catch(() => undefined);
            return;
          }
          try {
            const { done, value } = await reader.read();
            if (streamClosed) {
              return;
            }
            if (done) {
              finish();
              streamController.close();
              return;
            }
            streamController.enqueue(value);
          } catch (error) {
            if (streamClosed) {
              return;
            }
            const reason = errorOf(error);
            finish();
            streamController.error(reason);
          }
        },
        async cancel(reason) {
          finish();
          await reader.cancel(reason).catch(() => undefined);
        },
      });

      return new Response(wrappedBody, {
        status: response.status,
        statusText: response.statusText,
        headers: response.headers,
      });
    };

    return { signal, clear, errorOf, race, wrapResponse };
  }

  protected async fetchRawUnbounded(
    url: string,
    request: RequestInitWithOptions,
  ): Promise<Response> {
    const options: ResolvedFetchOptions = {
      key: request.key,
      raw: true,
      unix: request.unix,
    };

    request.method ??= "GET";

    if (this.log.isLevelEnabled("TRACE")) {
      this.log.trace("Request", {
        url: this.redaction.url(url),
        method: request.method,
        body: this.redaction.body(request.body),
        headers: this.redactHeaders(request.headers),
        options,
      });
    }

    await this.alepha.events.emit("client:fetch:before", {
      url,
      options,
      request,
    });

    const signal = this.callerSignal(request.signal ?? undefined);
    const transportRequest: TransportRequestInit = {
      ...request,
      signal,
    };

    const run = async (req: TransportRequestInit): Promise<Response> => {
      try {
        const response = await this.reach(url, req);
        this.log.debug("Response", {
          url,
          status: response.status,
        });
        await this.alepha.events.emit("client:fetch:after", {
          url,
          request: req,
          response,
        });
        return response;
      } catch (error) {
        if (this.alepha.context.isAbortError(error, req.signal ?? undefined)) {
          this.log.debug("Request aborted", { url });
        }
        throw error;
      }
    };

    if (!this.tracer.current()) {
      return run(transportRequest);
    }

    const method = (transportRequest.method ?? "GET").toUpperCase();
    const host = this.hostOf(url);
    return this.tracer.startSpan(
      host ? `${method} ${host}` : method,
      { kind: "client" },
      (span) => {
        span.setAttribute("http.request.method", method);
        span.setAttribute("server.address", host);
        const traced = this.withTraceparent(transportRequest);
        return run(traced).then(
          (response) => {
            span.setAttribute("http.response.status_code", response.status);
            return response;
          },
          (error: unknown) => {
            const status = (error as { status?: unknown })?.status;
            if (typeof status === "number") {
              span.setAttribute("http.response.status_code", status);
            }
            throw error;
          },
        );
      },
    );
  }

  /**
   * The timeout a call runs under: its own, else the server-side default.
   * `undefined` for none.
   */
  protected timeoutOf(
    own: DurationLike | false | undefined,
  ): DurationLike | undefined {
    if (own !== undefined) {
      return own === false || own === 0 ? undefined : own;
    }
    if (this.alepha.isBrowser()) {
      return undefined;
    }
    return this.settings.timeout || undefined;
  }

  /**
   * {@link fetch} without its timeout.
   */
  protected async fetchUnbounded<T extends ZType>(
    url: string,
    request: RequestInitWithOptions<T>,
    wrapResponse?: (response: Response) => Response,
  ): Promise<FetchResponse<Infer<T>>> {
    const options: ResolvedFetchOptions = {
      cache: request.localCache,
      schema: request.schema?.response,
      key: request.key,
      raw: request.raw,
      unix: request.unix,
    };

    request.method ??= "GET";

    // Guarded, not just redacted. The argument object is built before
    // `trace` is ever called, so every one of these helpers used to run on
    // every `fetch()` whatever the level was: `redactHeaders` allocates a
    // `Headers` and copies every entry, and `HttpClient` is on the hot path
    // (SSR, forwarded remote actions, `/api/_batch`). It also took
    // `new Headers(headers)`, which throws on a malformed name, off the
    // default path, so a bad header fails at `fetch` again instead of
    // earlier inside a logging expression that does not point at the cause.
    if (this.log.isLevelEnabled("TRACE")) {
      this.log.trace("Request", {
        url: this.redaction.url(url),
        method: request.method,
        body: this.redaction.body(request.body),
        headers: this.redactHeaders(request.headers),
        options,
      });
    }

    // Namespace the shared cache + in-flight dedup by Unix socket path and
    // caller identity. Dummy hosts (`http://localhost/...`) are common across
    // distinct Unix sockets, and on the server one singleton HttpClient serves
    // many users concurrently. Anonymous TCP requests resolve to "", leaving
    // existing keys unchanged.
    const unixScope = request.unix ? `\u0000unix:${request.unix}` : "";
    const identityScope = this.identityScope(request);
    const cacheKey = url + unixScope + identityScope;

    // Only add automatic ETag if user didn't explicitly provide headers.
    // Raw responses carry a single-use body stream and are never cached.
    const cached = options.raw ? undefined : await this.cache.get(cacheKey);
    if (cached && request.method === "GET") {
      if (cached.etag) {
        request.headers = new Headers(request.headers);
        if (!request.headers.has("if-none-match")) {
          request.headers.set("if-none-match", cached.etag);
        }
      } else {
        return {
          data: cached.data as Infer<T>,
          status: 200,
          statusText: "OK",
          headers: new Headers(),
        };
      }
    }

    await this.alepha.events.emit("client:fetch:before", {
      url,
      options,
      request,
    });

    // Deduplicate concurrent identical requests for idempotent methods only.
    // Non-idempotent methods (POST, PUT, PATCH, DELETE) must always execute
    // since each call may produce a different side effect. Raw responses are
    // never deduplicated because a Web `Response` body can only be read once.
    const isIdempotent =
      request.method === "GET" ||
      request.method === "HEAD" ||
      request.method === "OPTIONS";
    const key = options.raw
      ? undefined
      : (options.key ??
        (isIdempotent
          ? JSON.stringify({
              url,
              method: request.method,
              unix: request.unix ?? "",
              scope: identityScope,
            })
          : undefined));

    // The caller's signal: its explicit one composed with the ambient one
    // (#E85), so a request whose client left stops its outbound calls. The
    // browser keeps its explicit cancellation only (`useAction`, `useQuery`).
    const signal = this.callerSignal(request.signal ?? undefined);

    if (!key) {
      return this.send(
        url,
        { ...request, signal },
        options,
        cacheKey,
        wrapResponse,
      );
    }

    // Deduplicated: the fetch is shared by every caller that joins it, so it
    // never takes one caller's signal. It runs detached, each caller races
    // its own signal, and the fetch is aborted once its last caller left.
    let pending = this.pendingRequests[key];
    if (pending) {
      // Log the URL, not the raw key (which carries the identity hash).
      this.log.info("Request already pending", {
        url,
        method: request.method,
      });
    } else {
      const controller = new AbortController();
      const entry: HttpClientPendingRequest = {
        controller,
        waiters: 0,
        promise: this.alepha.context
          .detachSignal(() =>
            this.send(
              url,
              { ...request, signal: controller.signal },
              options,
              cacheKey,
            ),
          )
          .finally(() => {
            if (this.pendingRequests[key] === entry) {
              delete this.pendingRequests[key];
            }
          }),
      };
      // The shared promise is observed through `join`; this keeps a fetch
      // whose callers all left from rejecting unhandled.
      entry.promise.catch(() => undefined);
      this.pendingRequests[key] = entry;
      pending = entry;
    }

    return this.join(key, pending, signal);
  }

  /**
   * The signal a call runs under: its explicit `signal` composed with the
   * ambient one, or either alone. Explicit only in the browser.
   */
  protected callerSignal(explicit?: AbortSignal): AbortSignal | undefined {
    if (this.alepha.isBrowser()) {
      return explicit;
    }
    const ambient = this.alepha.context.signal;
    if (!explicit || explicit === ambient) {
      return ambient;
    }
    return AbortSignal.any([explicit, ambient]);
  }

  /**
   * Wait for a shared fetch as one of its callers: settle with it, or reject
   * with `signal`'s reason as soon as that caller's signal aborts. The
   * shared fetch is aborted when the last caller has gone, and leaves the
   * pending map at once: a caller arriving after that (a component that
   * remounts, as React StrictMode does) starts its own fetch instead of
   * joining one that only rejects with the previous caller's reason.
   */
  protected join<T>(
    key: string,
    pending: HttpClientPendingRequest,
    signal: AbortSignal | undefined,
  ): Promise<T> {
    pending.waiters++;
    const leave = (reason?: unknown) => {
      pending.waiters--;
      if (reason !== undefined && pending.waiters === 0) {
        if (this.pendingRequests[key] === pending) {
          delete this.pendingRequests[key];
        }
        pending.controller.abort(reason);
      }
    };

    if (!signal) {
      return pending.promise.finally(() => leave()) as Promise<T>;
    }

    return new Promise<T>((resolve, reject) => {
      const onAbort = () => {
        leave(signal.reason);
        reject(signal.reason);
      };
      if (signal.aborted) {
        onAbort();
        return;
      }
      signal.addEventListener("abort", onAbort, { once: true });
      pending.promise.then(
        (value) => {
          signal.removeEventListener("abort", onAbort);
          leave();
          resolve(value as T);
        },
        (error) => {
          signal.removeEventListener("abort", onAbort);
          leave();
          reject(error);
        },
      );
    });
  }

  /**
   * Send the request and decode its response, caching it when asked.
   */
  protected send(
    url: string,
    request: TransportRequestInit,
    options: ResolvedFetchOptions,
    cacheKey: string,
    wrapResponse?: (response: Response) => Response,
  ): Promise<FetchResponse> {
    if (!this.tracer.current()) {
      return this.sendUntraced(url, request, options, cacheKey, wrapResponse);
    }

    // One `client` span per call (#E86), and the trace sent on with it. The
    // attributes name the host, never the URL: a path or a query string can
    // hold ids and tokens.
    const method = (request.method ?? "GET").toUpperCase();
    const host = this.hostOf(url);
    return this.tracer.startSpan(
      host ? `${method} ${host}` : method,
      { kind: "client" },
      (span) => {
        span.setAttribute("http.request.method", method);
        span.setAttribute("server.address", host);
        const traced = this.withTraceparent(request);
        return this.sendUntraced(
          url,
          traced,
          options,
          cacheKey,
          wrapResponse,
        ).then(
          (response) => {
            span.setAttribute("http.response.status_code", response.status);
            return response;
          },
          (error: unknown) => {
            const status = (error as { status?: unknown })?.status;
            if (typeof status === "number") {
              span.setAttribute("http.response.status_code", status);
            }
            throw error;
          },
        );
      },
    );
  }

  /**
   * `request` with a `traceparent` header for the active span, unless the
   * caller set one or the tracer propagates none (the browser, workerd).
   */
  protected withTraceparent<R extends RequestInit>(request: R): R {
    const traceparent = this.tracer.traceparent();
    if (!traceparent) {
      return request;
    }
    const headers = new Headers(request.headers);
    if (headers.has("traceparent")) {
      return request;
    }
    headers.set("traceparent", traceparent);
    return { ...request, headers };
  }

  /**
   * The host of `url`, for the span name, or `""` for a relative URL.
   */
  protected hostOf(url: string): string {
    try {
      return new URL(url).host;
    } catch {
      return "";
    }
  }

  /**
   * {@link send} without its span.
   */
  protected sendUntraced(
    url: string,
    request: TransportRequestInit,
    options: ResolvedFetchOptions,
    cacheKey: string,
    wrapResponse?: (response: Response) => Response,
  ): Promise<FetchResponse> {
    return this.reach(url, request)
      .then(async (rawResponse) => {
        const response = wrapResponse ? wrapResponse(rawResponse) : rawResponse;
        this.log.debug("Response", {
          url,
          status: response.status,
        });

        await this.alepha.events.emit("client:fetch:after", {
          url,
          request,
          response,
        });

        const fetchResponse: FetchResponse = {
          data: await this.responseData(response, options, cacheKey, {
            method: request.method,
            url,
          }),
          status: response.status,
          statusText: response.statusText,
          headers: response.headers,
          raw: response,
        };

        if (request.method === "GET" && !options.raw) {
          if (options.cache) {
            await this.cache.set(
              cacheKey,
              { data: fetchResponse.data },
              typeof options.cache === "boolean" ? undefined : options.cache,
            );
          } else if (!this.alepha.isBrowser()) {
            // only cache etag on server, browser can handle etag itself
            const etag = response.headers.get("etag") ?? undefined;
            if (etag) {
              await this.cache.set(cacheKey, {
                data: fetchResponse.data,
                etag,
              });
            }
          }
        }

        return fetchResponse;
      })
      .catch((error: unknown) => {
        // An abort is an outcome, not a failure (#E85): debug, and the
        // signal's reason propagates as is.
        if (
          this.alepha.context.isAbortError(error, request.signal ?? undefined)
        ) {
          this.log.debug("Request aborted", { url });
        }
        throw error;
      });
  }

  /**
   * {@link transport}, sent again when it rejects (`networkRetries`, reads
   * only) or when an intermediate edge answers with a gateway error page
   * (`edgeRetries`).
   *
   * A rejection is the absence of an HTTP answer: the connection was reset,
   * or never opened. That says nothing about the server, and a read costs
   * nothing to repeat. A write is never sent again on a transport error,
   * since the server may have received it and only the answer was lost. An
   * edge error page whose body is not the app's JSON error shape is retried
   * for reads on 502/503/504/520-527/530, and for writes only on pre-origin
   * connection errors (521, 522, 523, 525, 526, 530) that prove the request
   * never reached the origin, whenever the body can be sent again. Neither
   * retries a call whose signal aborted, a timeout included, nor any 4xx,
   * 500 or app JSON error.
   */
  protected async reach(
    url: string,
    request: TransportRequestInit,
  ): Promise<Response> {
    const method = (request.method ?? "GET").toUpperCase();
    const isIdempotent =
      method === "GET" || method === "HEAD" || method === "OPTIONS";
    const networkRetries =
      method === "GET" || method === "HEAD"
        ? (this.settings.networkRetries ?? 0)
        : 0;
    const edgeRetries = this.isReplayable(request)
      ? (this.settings.edgeRetries ?? 0)
      : 0;

    for (let attempt = 1; ; attempt += 1) {
      const signal = request.signal ?? undefined;
      let response: Response;
      try {
        response = await this.invokeTransport(url, request);
      } catch (error) {
        if (
          attempt > networkRetries ||
          signal?.aborted ||
          this.alepha.context.isAbortError(error, signal)
        ) {
          throw error;
        }
        const cause = (error as { cause?: unknown })?.cause;
        this.log.warn(
          `Network error on ${method} ${this.redaction.url(url)}, retrying (${attempt}/${networkRetries})`,
          {
            error: error instanceof Error ? error.message : String(error),
            cause: cause instanceof Error ? cause.message : undefined,
          },
        );
        await this.dateTime.wait(this.retryDelay(attempt), { signal });
        continue;
      }

      if (
        attempt <= edgeRetries &&
        !signal?.aborted &&
        (await this.isEdgeErrorResponse(response, isIdempotent))
      ) {
        await response.body?.cancel().catch(() => undefined);
        this.log.warn(
          `Edge ${response.status} on ${method} ${this.redaction.url(url)}, retrying (${attempt}/${edgeRetries})`,
        );
        await this.dateTime.wait(this.retryDelay(attempt), { signal });
        continue;
      }

      return response;
    }
  }

  /**
   * Whether `status` is a gateway or Cloudflare edge error code safe to retry
   * for this request. Reads may retry any gateway/edge error (502, 503, 504,
   * 520-527, 530); writes only retry pre-origin connection errors (521, 522,
   * 523, 525, 526, 530) that prove the origin was never reached.
   */
  protected isEdgeErrorStatus(status: number, idempotent: boolean): boolean {
    if (
      status === 521 ||
      status === 522 ||
      status === 523 ||
      status === 525 ||
      status === 526 ||
      status === 530
    ) {
      return true;
    }
    if (!idempotent) {
      return false;
    }
    return (
      status === 502 ||
      status === 503 ||
      status === 504 ||
      status === 520 ||
      status === 524 ||
      status === 527
    );
  }

  /**
   * Whether `response` is an edge error page rather than an answer from the
   * app itself: a retryable edge status whose body is not Alepha's JSON error
   * shape (`errorSchema`).
   */
  protected async isEdgeErrorResponse(
    response: Response,
    idempotent: boolean,
  ): Promise<boolean> {
    if (!this.isEdgeErrorStatus(response.status, idempotent)) {
      return false;
    }
    const contentType = (
      response.headers.get("content-type") ?? ""
    ).toLowerCase();
    if (!contentType.startsWith("application/json")) {
      return true;
    }
    const json = await response
      .clone()
      .json()
      .catch(() => undefined);
    return !errorSchema.safeParse(json).success;
  }

  /**
   * Whether `request` can be sent again without reading from a spent stream.
   */
  protected isReplayable(request: RequestInit): boolean {
    const body = request.body;
    if (body == null || typeof body === "string") {
      return true;
    }
    if (
      typeof ReadableStream !== "undefined" &&
      body instanceof ReadableStream
    ) {
      return false;
    }
    if (
      typeof (body as unknown as Record<symbol, unknown>)[
        Symbol.asyncIterator
      ] === "function"
    ) {
      return false;
    }
    return true;
  }

  /**
   * Milliseconds before the retry that follows failed attempt `attempt`
   * (1-based): 500, 1000, 2000, capped at 5000, with +/-25% jitter.
   */
  protected retryDelay(attempt: number): number {
    const base = Math.min(500 * 2 ** (attempt - 1), 5_000);
    return Math.round(base * (0.75 + Math.random() * 0.5));
  }

  /**
   * Wrapper around {@link transport} that records server-side outbound HTTP
   * subrequests and dispatches `client:transport:after` for runtime rules
   * (`http.repeated-call`, `http.slow-upstream`, `cf.subrequest-budget`)
   * without monkey-patching `globalThis.fetch` and while keeping
   * `MemoryHttpClient`'s `transport()` override observed.
   */
  protected async invokeTransport(
    url: string,
    request: RequestInit,
  ): Promise<Response> {
    if (this.alepha.isBrowser()) {
      return this.transport(url, request);
    }

    request = this.withTextType(request);

    this.runtimeRules.recordSubrequest("http");
    const startedAt = this.runtimeRules.now();
    const method = (request.method ?? "GET").toUpperCase();
    const routeTemplate = this.alepha.context.get<string>(
      HttpClient.ROUTE_TEMPLATE_KEY,
    );
    // alepha-allow no-bare-error: captures a stack trace for transport diagnostics, never thrown
    const stack = new Error().stack;

    try {
      return await this.transport(url, request);
    } finally {
      const durationMs = this.runtimeRules.now() - startedAt;
      const done = this.alepha.events.dispatch(
        "client:transport:after",
        {
          method,
          url,
          routeTemplate,
          durationMs,
          stack,
        },
        true,
      );
      if (done) {
        done.catch(() => undefined);
      }
    }
  }

  /**
   * Names the type of a text body that has none, as the fetch standard says:
   * Bun's `fetch` sends such a body with no content type at all, where
   * Node.js adds this one.
   */
  protected withTextType(request: RequestInit): RequestInit {
    if (typeof request.body !== "string") return request;
    const headers = new Headers(request.headers);
    if (headers.has("content-type")) return request;
    headers.set("content-type", "text/plain;charset=UTF-8");
    return { ...request, headers: Object.fromEntries(headers) };
  }

  /**
   * The one place a call reaches the network: every `fetch`, `fetchAction`
   * and `fetchStream` ends here, after its timeout, signal, cache, span and
   * headers are settled, and before its response is decoded.
   *
   * A test double overrides this and nothing else (`MemoryHttpClient`), so
   * everything above it keeps running for real.
   */
  protected transport(
    url: string,
    request: TransportRequestInit,
  ): Promise<Response> {
    if (!request.unix) {
      return fetch(url, request);
    }

    if (typeof (globalThis as { Bun?: unknown }).Bun !== "undefined") {
      return fetch(url, request as RequestInit);
    }

    if (
      !this.alepha.isBrowser() &&
      typeof process !== "undefined" &&
      Boolean(process.versions?.node)
    ) {
      return this.nodeUnixTransport(url, request, request.unix);
    }

    return Promise.reject(
      new AlephaError(
        "Unix domain sockets are only supported on Node.js and Bun.",
      ),
    );
  }

  /**
   * Send an HTTP request over a Unix domain socket on Node.js using a dynamic
   * `node:http` import (keeping `HttpClient` free of static `node:*` imports
   * for browser and workerd bundles).
   *
   * Preserves raw Node errno codes (`ENOENT`, `ECONNREFUSED`, `EACCES`,
   * `EPERM`) on transport errors and streams the response body through
   * `Readable.toWeb`.
   */
  protected async nodeUnixTransport(
    url: string,
    request: RequestInit,
    socketPath: string,
  ): Promise<Response> {
    const [{ request: httpRequest }, { Readable }] = await Promise.all([
      import("node:http"),
      import("node:stream"),
    ]);

    const parsed = new URL(url, "http://localhost");
    const method = (request.method ?? "GET").toUpperCase();
    const headers: Record<string, string> = {};
    if (request.headers) {
      new Headers(request.headers).forEach((value, key) => {
        headers[key] = value;
      });
    }
    if (!headers.host && parsed.host) {
      headers.host = parsed.host;
    }

    const encodedBody = await this.encodeUnixBody(request.body, headers);
    const signal = request.signal ?? undefined;

    if (signal?.aborted) {
      throw (
        signal.reason ??
        new DOMException("The operation was aborted.", "AbortError")
      );
    }

    return await new Promise<Response>((resolve, reject) => {
      let settled = false;
      const done = (fn: () => void) => {
        if (settled) {
          return;
        }
        settled = true;
        signal?.removeEventListener("abort", onAbort);
        fn();
      };

      const req = httpRequest(
        {
          socketPath,
          method,
          path: `${parsed.pathname}${parsed.search}`,
          headers,
        },
        (res) => {
          const status = res.statusCode ?? 200;
          const statusText = res.statusMessage ?? "";
          const responseHeaders = new Headers();
          for (const [key, value] of Object.entries(res.headers)) {
            if (Array.isArray(value)) {
              for (const item of value) {
                responseHeaders.append(key, item);
              }
            } else if (value !== undefined) {
              responseHeaders.set(key, value);
            }
          }

          const hasNoBody =
            method === "HEAD" ||
            status === 204 ||
            status === 205 ||
            status === 304;

          try {
            if (hasNoBody) {
              res.resume();
              const response = new Response(null, {
                status,
                statusText,
                headers: responseHeaders,
              });
              done(() => resolve(response));
              return;
            }

            const onStreamAbort = () => {
              res.destroy(
                signal?.reason instanceof Error
                  ? signal.reason
                  : new DOMException(
                      "The operation was aborted.",
                      "AbortError",
                    ),
              );
            };
            if (signal) {
              signal.addEventListener("abort", onStreamAbort, { once: true });
              res.once("close", () => {
                signal.removeEventListener("abort", onStreamAbort);
              });
            }

            const webStream = Readable.toWeb(
              res,
            ) as unknown as ReadableStream<Uint8Array>;
            const response = new Response(webStream, {
              status,
              statusText,
              headers: responseHeaders,
            });
            done(() => resolve(response));
          } catch (error) {
            res.resume();
            done(() => reject(error));
          }
        },
      );

      const onAbort = () => {
        req.destroy();
        done(() =>
          reject(
            signal?.reason ??
              new DOMException("The operation was aborted.", "AbortError"),
          ),
        );
      };

      if (signal) {
        signal.addEventListener("abort", onAbort, { once: true });
      }

      req.on("error", (error) => {
        if (signal?.aborted) {
          done(() =>
            reject(
              signal.reason ??
                new DOMException("The operation was aborted.", "AbortError"),
            ),
          );
          return;
        }
        done(() => reject(error));
      });

      if (encodedBody === undefined) {
        req.end();
      } else if (encodedBody instanceof Uint8Array) {
        req.end(encodedBody);
      } else {
        const nodeStream = Readable.fromWeb(
          encodedBody as unknown as import("node:stream/web").ReadableStream,
        );
        nodeStream.on("error", (error) => {
          req.destroy(error);
        });
        nodeStream.pipe(req);
      }
    });
  }

  /**
   * Convert a Web `RequestInit.body` into bytes or a `ReadableStream` for
   * Node's `http.request`. Populates `content-length` / `content-type` when
   * known and absent from `headers`.
   */
  protected async encodeUnixBody(
    body: RequestInit["body"],
    headers: Record<string, string>,
  ): Promise<Uint8Array | ReadableStream<Uint8Array> | undefined> {
    if (body === undefined || body === null) {
      return undefined;
    }

    if (typeof body === "string") {
      const bytes = new TextEncoder().encode(body);
      headers["content-length"] ??= String(bytes.byteLength);
      return bytes;
    }

    if (body instanceof Uint8Array) {
      headers["content-length"] ??= String(body.byteLength);
      return body;
    }

    if (body instanceof ArrayBuffer) {
      const bytes = new Uint8Array(body);
      headers["content-length"] ??= String(bytes.byteLength);
      return bytes;
    }

    if (ArrayBuffer.isView(body)) {
      const bytes = new Uint8Array(
        body.buffer,
        body.byteOffset,
        body.byteLength,
      );
      headers["content-length"] ??= String(bytes.byteLength);
      return bytes;
    }

    if (body instanceof URLSearchParams) {
      const bytes = new TextEncoder().encode(body.toString());
      headers["content-type"] ??=
        "application/x-www-form-urlencoded;charset=UTF-8";
      headers["content-length"] ??= String(bytes.byteLength);
      return bytes;
    }

    if (body instanceof Blob) {
      const bytes = new Uint8Array(await body.arrayBuffer());
      if (body.type && !headers["content-type"]) {
        headers["content-type"] = body.type;
      }
      headers["content-length"] ??= String(bytes.byteLength);
      return bytes;
    }

    if (typeof FormData !== "undefined" && body instanceof FormData) {
      const encoded = new Response(body);
      const contentType = encoded.headers.get("content-type");
      if (contentType && !headers["content-type"]) {
        headers["content-type"] = contentType;
      }
      const bytes = new Uint8Array(await encoded.arrayBuffer());
      headers["content-length"] ??= String(bytes.byteLength);
      return bytes;
    }

    if (
      typeof ReadableStream !== "undefined" &&
      body instanceof ReadableStream
    ) {
      return body as ReadableStream<Uint8Array>;
    }

    throw new AlephaError(
      "Unsupported request body type for Unix domain socket transport.",
    );
  }

  /**
   * Headers whose value never reaches the trace line.
   *
   * The trace printed every header verbatim, so a request carrying a session
   * cookie or a bearer token wrote the credential itself into the log. Both
   * of those are enough to act as the user, so neither can be there whatever
   * the level is set to.
   */
  protected readonly redactedHeaders = new Set([
    "authorization",
    "cookie",
    "set-cookie",
    "proxy-authorization",
  ]);

  /**
   * A copy of the headers with credentials replaced, for logging only.
   *
   * Goes through `Headers` so every accepted `HeadersInit` shape (a plain
   * object, an entry array, a `Headers`) is handled the same way and the
   * names arrive lowercased.
   */
  protected redactHeaders(headers: HeadersInit | undefined): unknown {
    if (!headers) {
      return headers;
    }
    const out: Record<string, string> = {};
    new Headers(headers).forEach((value, key) => {
      out[key] = this.redactedHeaders.has(key) ? "[redacted]" : value;
    });
    return out;
  }

  /**
   * Derive a per-identity discriminant from the request's credentials so the
   * shared cache and in-flight dedup can't hand one user another's response.
   * Returns "" when no authorization/cookie is present (anonymous), keeping the
   * key equal to the bare URL. The credential material is hashed, never placed
   * verbatim into a key that may be logged.
   */
  protected identityScope(request: { headers?: HeadersInit }): string {
    if (!request.headers) {
      return "";
    }
    const headers = new Headers(request.headers);
    const auth = headers.get("authorization") ?? "";
    const cookie = headers.get("cookie") ?? "";
    if (!auth && !cookie) {
      return "";
    }
    // Escapes, not literal control bytes: raw \x00 in the source makes the
    // whole file "binary" to grep/git-diff/code search, which silently return
    // nothing for it.
    return `\u0000${this.hashScope(`${auth}\u0001${cookie}`)}`;
  }

  /**
   * Fast, collision-resistant string hash (two FNV-1a accumulators combined).
   * Used only to namespace a cache, not a security boundary; the remote still
   * authorizes every request.
   */
  protected hashScope(input: string): string {
    let h1 = 0x811c9dc5;
    let h2 = 0x811c9dc5 ^ 0x1234567;
    for (let i = 0; i < input.length; i++) {
      const c = input.charCodeAt(i);
      h1 = Math.imul(h1 ^ c, 0x01000193);
      h2 = Math.imul(h2 ^ c, 0x01000193);
    }
    return (h1 >>> 0).toString(36) + (h2 >>> 0).toString(36);
  }

  /**
   * The request {@link fetchAction} would send for `args.action`, encoded
   * and not sent: for a caller with its own way of sending it. Runs no hook.
   */
  public async createRequest(args: FetchActionArgs): Promise<Request> {
    const config = args.config ?? {};
    const headers: Record<string, string> = {};
    const init: RequestInit = { method: args.action.method ?? "GET" };
    await this.body(init, headers, args.action, config);
    return new Request(this.url(args.host ?? "", args.action, config), {
      ...init,
      headers,
    });
  }

  /**
   * Read a response as {@link fetchAction} does: its decoded data, or the
   * typed error of a 4xx/5xx, thrown. `request` names the call in an error
   * whose body carries no message.
   */
  public readResponse(
    response: Response,
    request?: { method?: string; url?: string },
  ): Promise<any> {
    return this.responseData(response, {}, undefined, request);
  }

  protected url(
    host: string,
    action: HttpAction,
    args: ServerRequestConfigEntry,
  ) {
    let url = host;

    if (action.prefix) {
      url += action.prefix;
    }

    url += action.path;
    url = this.pathVariables(url, action, args);
    url = this.queryParams(url, action, args);

    return url;
  }

  protected async body(
    init: RequestInit,
    headers: Record<string, string>,
    action: HttpAction,
    args: ServerRequestConfigEntry = {},
  ) {
    const hasHeader =
      typeof init.headers === "object" &&
      "content-type" in init.headers &&
      init.headers["content-type"] === "multipart/form-data";

    if (hasHeader || isMultipart(action)) {
      if (typeof init.headers === "object" && "content-type" in init.headers) {
        delete (init.headers as Record<string, unknown>)["content-type"]; // fetch() will fill this for us
      }

      const formData = new FormData();

      for (const [key, value] of Object.entries(args.body ?? {})) {
        if (typeof value === "string") {
          formData.append(key, value);
          continue;
        }
        if (value instanceof Blob) {
          formData.append(key, value);
          continue;
        }
        if (isFileLike(value)) {
          // FileLike must be transformed to WebFile
          formData.append(
            key,
            new File([await value.arrayBuffer()], value.name, {
              type: value.type,
            }),
          );
          continue;
        }
        // Numbers, booleans, arrays and objects were silently dropped, and
        // the server then refused the body for the missing field. The
        // multipart parser decodes scalars through the codec, so a string is
        // what it expects here.
        if (value == null) {
          continue;
        }
        if (typeof value === "object") {
          formData.append(key, JSON.stringify(value));
          continue;
        }
        formData.append(key, String(value as number | boolean | bigint));
      }

      init.body = formData;

      return;
    }

    if (!init.body && action.schema?.body) {
      // A `z.text()` body travels as plain text, the way the server's body
      // parser reads it; JSON-encoding it sent `"\"Hello\""` with the quotes.
      if (z.schema.isString(action.schema.body)) {
        headers["content-type"] = "text/plain";
        init.body = String(args.body);
        return;
      }
      headers["content-type"] = "application/json";
      init.body = this.alepha.codec.encode(action.schema?.body, args.body, {
        as: "string",
      });
    }
  }

  protected async responseData(
    response: Response,
    options: ResolvedFetchOptions,
    cacheKey?: string,
    request?: { method?: string; url?: string },
  ): Promise<any> {
    if (options.raw) {
      if (response.status >= 400) {
        const contentType = (
          response.headers.get("Content-Type") ?? ""
        ).toLowerCase();
        throw await this.responseError(response, contentType, request);
      }
      return response;
    }

    if (response.status === 304) {
      // The key the entry was stored under, identity scope included: the
      // bare `response.url` missed every authenticated entry and answered "".
      let key = cacheKey ?? response.url;
      if (cacheKey === undefined && typeof window !== "undefined") {
        key = key.replace(window.location.origin, "");
      }

      const cached = await this.cache.get(key);
      if (cached) {
        return cached.data;
      }

      // if no cached data (etag-only routes), return empty string
      return "";
    }

    if (response.status === 204) {
      return;
    }

    // Lower case: a media type is case-insensitive (RFC 9110, 8.3.1).
    const contentType = (
      response.headers.get("Content-Type") ?? ""
    ).toLowerCase();

    // Before any body branch: a text/html error page used to come back as
    // DATA because the text branch ran first, so a 404 "Not Found" resolved.
    if (response.status >= 400) {
      throw await this.responseError(response, contentType, request);
    }

    if (this.isMaybeFile(response)) {
      return this.createFileLike(response);
    }

    if (contentType.startsWith("text/")) {
      return await response.text();
    }

    if (contentType.startsWith("application/json")) {
      const json = await response.json();

      if (options.schema) {
        return this.alepha.codec.decode(options.schema, json);
      }

      return json;
    }

    return response;
  }

  /**
   * Build the error for a 4xx/5xx response and emit `client:request:error`.
   *
   * A JSON body in the framework's own error shape (`{ name, message, data }`)
   * is decoded as such, into the class registered under its `name` when there
   * is one (`HttpError.fromJSON`), the response status filling `data.status`
   * when the body omits it; any
   * other JSON (`{ "error": "invalid_grant" }` from a third party) keeps the
   * HTTP status and its best message instead of failing schema validation,
   * and a text body becomes the message, truncated.
   */
  protected async responseError(
    response: Response,
    contentType: string,
    request?: { method?: string; url?: string },
  ): Promise<HttpError> {
    let error: HttpError;
    if (contentType.toLowerCase().startsWith("application/json")) {
      const json = await response.json().catch(() => undefined);
      const parsed = errorSchema.safeParse(json);
      // A registered name (an `$error` constant, a built-in) rebuilds its
      // class, so `instanceof QuotaExceeded` holds here as on the server.
      const fallbackMessage =
        json?.message ??
        json?.error ??
        (request?.url !== undefined
          ? `${response.status} ${(request.method ?? "GET").toUpperCase()} ${this.redaction.url(request.url)}: ${response.statusText || "Unexpected response"}`
          : response.statusText);
      error = parsed.success
        ? HttpError.fromJSON({
            ...parsed.data,
            data: { status: response.status, ...parsed.data.data },
          })
        : new HttpError(
            { status: response.status },
            {
              message: String(fallbackMessage),
            },
          );
    } else {
      const text = await response.text().catch(() => "");
      const snippet = text.replace(/\s+/g, " ").trim().slice(0, 200);
      const detail =
        snippet ||
        `An error occurred while fetching the resource. (${response.statusText})`;
      const target =
        request?.url !== undefined
          ? `${response.status} ${(request.method ?? "GET").toUpperCase()} ${this.redaction.url(request.url)}`
          : `${response.status}`;
      error = new HttpError(
        { status: response.status },
        {
          message: `${target}: ${detail}`,
        },
      );
    }

    await this.alepha.events.emit("client:request:error", { error });

    return error;
  }

  protected isMaybeFile(response: Response): boolean {
    const contentType = response.headers.get("Content-Type")?.toLowerCase();
    if (!contentType) {
      return false;
    }

    if (
      response.headers
        .get("Content-Disposition")
        ?.toLowerCase()
        .includes("attachment")
    ) {
      return true; // If Content-Disposition indicates an attachment, treat it as a file
    }

    return (
      contentType.startsWith("application/octet-stream") ||
      contentType.startsWith("application/pdf") ||
      contentType.startsWith("application/zip") ||
      contentType.startsWith("image/") ||
      contentType.startsWith("video/") ||
      contentType.startsWith("audio/")
    );
  }

  /**
   * The file name a `Content-Disposition` header carries, or `undefined`.
   *
   * `filename*` (RFC 5987, percent-encoded UTF-8) wins when it is there and
   * readable, otherwise `filename`. Either way the result is a base name:
   * whatever path the server put in front of it is dropped, since a caller
   * may write the file under that name.
   */
  protected fileNameOf(disposition: string): string | undefined {
    const params = this.dispositionParams(disposition);

    // `charset'language'value`: only the first two apostrophes separate.
    const extended = /^([^']*)'[^']*'(.*)$/s.exec(
      params.get("filename*") ?? "",
    );
    if (extended && extended[1].toLowerCase() === "utf-8") {
      try {
        const name = this.baseName(decodeURIComponent(extended[2]));
        if (name) {
          return name;
        }
      } catch {
        // not percent-encoded UTF-8 after all: the plain name below
      }
    }

    return this.baseName(params.get("filename") ?? "");
  }

  /**
   * The parameters of a `Content-Disposition` header, by lower-case name. A
   * quoted value ends at its closing quote, whatever it contains (a `;`,
   * something that looks like another parameter), and the backslash escapes
   * the server wrote for `"` and `\` are undone. The first of a repeated
   * parameter wins.
   */
  protected dispositionParams(disposition: string): Map<string, string> {
    const parts: string[] = [];
    let current = "";
    let quoted = false;
    for (let i = 0; i < disposition.length; i++) {
      const char = disposition[i];
      if (quoted && char === "\\" && i + 1 < disposition.length) {
        current += char + disposition[++i];
        continue;
      }
      if (char === '"') {
        quoted = !quoted;
      }
      if (char === ";" && !quoted) {
        parts.push(current);
        current = "";
        continue;
      }
      current += char;
    }
    parts.push(current);

    const params = new Map<string, string>();
    for (const part of parts) {
      const equals = part.indexOf("=");
      if (equals === -1) {
        continue;
      }
      const name = part.slice(0, equals).trim().toLowerCase();
      let value = part.slice(equals + 1).trim();
      if (value.length >= 2 && value.startsWith('"') && value.endsWith('"')) {
        value = value.slice(1, -1).replace(/\\(.)/g, "$1");
      }
      if (name && !params.has(name)) {
        params.set(name, value);
      }
    }
    return params;
  }

  /**
   * The last segment of a name that may carry a path, with `/` or `\`, or
   * `undefined` when nothing usable is left (empty, `.`, `..`).
   */
  protected baseName(name: string): string | undefined {
    const base = name.split(/[\\/]/).pop() ?? "";
    return base === "" || base === "." || base === ".." ? undefined : base;
  }

  protected createFileLike(response: Response, defaultFileName = ""): FileLike {
    const name = this.fileNameOf(
      response.headers.get("Content-Disposition") ?? "",
    );
    return {
      name: name ?? defaultFileName,
      type: response.headers.get("Content-Type") ?? "application/octet-stream",
      size: Number(response.headers.get("Content-Length") ?? 0),
      // alepha-allow no-date-now: file metadata, the moment a download was received, never a decision the app makes
      lastModified: Date.now(),
      stream: () => {
        // `response.body` was right there: throwing here broke every
        // consumer piping a downloaded file straight into a bucket. A body
        // can only be read once, so say so instead of returning a stream
        // that silently yields nothing.
        if (response.bodyUsed) {
          throw new AlephaError(
            "This response body has already been consumed; stream() can only be called once.",
          );
        }
        if (!response.body) {
          throw new AlephaError("This response has no body to stream.");
        }
        return response.body;
      },
      arrayBuffer: async () => {
        return await response.arrayBuffer();
      },
      text: async () => {
        return await response.text();
      },
    };
  }

  public pathVariables(
    url: string,
    action: { schema?: { params?: ZObject } },
    args: ServerRequestConfigEntry = {},
  ): string {
    if (typeof args.params === "object") {
      const params = action.schema?.params
        ? (this.alepha.codec.decode(
            action.schema.params,
            args.params,
          ) as Record<string, any>)
        : args.params;

      // One regex pass, substituting only declared keys:
      //
      // - the token is matched whole, so `:id` can no longer eat the prefix of
      //   `:idType` (`/a/:idType/:id` used to become `/a/1Type/:id`);
      // - a replace *function* means `$&` / `$'` inside a value stay literal
      //   instead of being expanded as substitution patterns;
      // - values are percent-encoded, so `/`, `?`, `#` and spaces can no
      //   longer break out of their segment.
      //
      // Unknown tokens are left untouched: that also keeps the port in
      // `http://host:3000` from being read as a parameter.
      url = url.replace(
        /\{([A-Za-z0-9_]+)\}|:([A-Za-z0-9_]+)/g,
        (match, braced, colon) => {
          const key = braced ?? colon;
          return Object.hasOwn(params, key)
            ? encodeURIComponent(String(params[key]))
            : match;
        },
      );
    }

    return url;
  }

  public queryParams(
    url: string,
    action: { schema?: { query?: ZObject } },
    args: ServerRequestConfigEntry = {},
  ): string {
    if (typeof args.query === "object") {
      // A copy when it is the caller's own object: the loop below drops
      // keys and rewrites values, and a caller may use its query again.
      const query = action.schema?.query
        ? this.alepha.codec.decode(action.schema.query, args.query ?? {})
        : { ...args.query };

      for (const key of Object.keys(query)) {
        if (query[key] === undefined) {
          delete query[key];
        }
        if (typeof query[key] === "object") {
          query[key] = JSON.stringify(query[key]);
        }
      }

      const params = new URLSearchParams(
        query as Record<string, string>,
      ).toString();
      return params ? `${url}?${params}` : url;
    }
    return url;
  }
}

// ---------------------------------------------------------------------------------------------------------------------

export interface FetchOptions<T extends ZType = ZType> {
  /**
   * Key to identify the request in the pending requests.
   */
  key?: string;

  /**
   * The schema to validate the response against.
   */
  schema?: {
    response?: T;
  };

  /**
   * Built-in cache options.
   */
  localCache?: boolean | number | DurationLike;

  /**
   * How long the call may take, headers and body, before it rejects with a
   * `TimeoutError`. `false` or `0`: no timeout.
   *
   * On the server, `fetch` defaults to the `httpClientOptions` atom (30
   * seconds); `fetchAction` (a call to the app's own action) and the browser
   * have no default.
   */
  timeout?: DurationLike | false;

  /**
   * Path to a Unix domain socket to connect to instead of TCP.
   *
   * Supported on Bun (native `fetch(..., { unix })`) and Node.js (dynamic
   * `node:http` `socketPath`). The URL's hostname becomes the `Host` header
   * (for example `http://localhost/health`).
   */
  unix?: string;

  /**
   * When `true`, skip response body parsing (JSON, text, file) and return the
   * untouched `Response` as `data` while still throwing `HttpError` on 4xx/5xx.
   *
   * Useful for NDJSON sent as `application/json`, raw multiplexed byte streams
   * sent as `text/plain`, or callers that consume `response.body` directly.
   * Raw calls are never cached or deduplicated.
   */
  raw?: boolean;
}

export type TransportRequestInit = RequestInit & {
  unix?: string;
};

export type RequestInitWithOptions<T extends ZType = ZType> = RequestInit &
  FetchOptions<T>;

/**
 * Internal resolved fetch options, built in {@link HttpClient.fetch},
 * consumed by {@link HttpClient.responseData} and the `client:fetch:before`
 * event. Distinct from the external {@link FetchOptions}: `schema` is the
 * already-unwrapped response schema and `cache` is the resolved cache directive.
 */
export interface ResolvedFetchOptions {
  key?: string;
  schema?: ZType;
  cache?: boolean | number | DurationLike;
  raw?: boolean;
  unix?: string;
}

export interface FetchResponse<T = any> {
  data: T;
  status: number;
  statusText: string;
  headers: Headers;
  raw?: Response;
}

export type HttpClientPendingRequests = Record<
  string,
  HttpClientPendingRequest | undefined
>;

/**
 * A deduplicated in-flight request, shared by every caller that joined it.
 */
export interface HttpClientPendingRequest {
  promise: Promise<any>;
  /**
   * Aborts the shared fetch; only once its last caller has gone.
   */
  controller: AbortController;
  waiters: number;
}

interface HttpClientCache {
  data: any;
  etag?: string;
}

export interface FetchActionArgs {
  action: HttpAction;
  host?: string;
  config?: ServerRequestConfigEntry;
  options?: ClientRequestOptions;
}

export interface HttpAction {
  method?: string;
  prefix?: string;
  path: string;
  contentType?: string;
  schema?: {
    params?: ZObject;
    query?: ZObject;
    body?: TRequestBody;
    response?: TResponseBody;
  };
}
