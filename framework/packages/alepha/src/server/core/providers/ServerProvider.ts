import { pipeline, Readable } from "node:stream";

import { $hook, $inject, AbortedError, Alepha } from "alepha";
import { DateTimeProvider } from "alepha/datetime";
import { $logger } from "alepha/logger";
import type { Route } from "alepha/router";

import type { RouteMethod } from "../constants/routeMethods.ts";
import { NodeServerRequestData } from "../helpers/NodeServerRequestData.ts";
import type {
  NodeRequestEvent,
  ServerRequestData,
  ServerResponse,
  WebRequestEvent,
} from "../interfaces/ServerRequest.ts";
import { ServerRouterProvider } from "./ServerRouterProvider.ts";

/**
 * Base server provider to handle incoming requests and route them.
 *
 * This is the default implementation for serverless environments.
 *
 * ServerProvider supports both Node.js HTTP requests and Web (Fetch API) requests.
 */
export class ServerProvider {
  protected readonly log = $logger();
  protected readonly alepha = $inject(Alepha);
  protected readonly dateTimeProvider = $inject(DateTimeProvider);
  protected readonly router = $inject(ServerRouterProvider);

  protected readonly internalServerErrorMessage = "Internal Server Error";

  // Pre-allocated error response to avoid object creation per failed request
  protected readonly internalErrorResponse = Object.freeze({
    status: 500,
    headers: Object.freeze({ "content-type": "text/plain" }),
    body: this.internalServerErrorMessage,
  });

  // Pre-bound error handler to avoid function allocation per request
  protected readonly handleInternalError = () => this.internalErrorResponse;

  /**
   * URL base (protocol + host) for a request's headers.
   */
  protected getUrlBase(headers: Record<string, string>): string {
    const proto =
      headers["x-forwarded-proto"] === "https" ? "https://" : "http://";
    return proto + (headers.host || "localhost");
  }

  /**
   * The answer to a HEAD request, from the response its GET route produced:
   * the same status, the same headers, and no body.
   *
   * `content-length` is the subtle half. RFC 9110 wants it to describe what a
   * GET would have returned, not the zero bytes actually sent, so a monitor
   * measuring a page's size gets a real number. A string or a buffer knows
   * its length; a STREAM does not, and a GET of one sends no `content-length`
   * either (it goes out chunked), so the honest answer there is to send none
   * rather than to drain the stream into a buffer nobody will read.
   *
   * Draining is also wrong for a second reason: the SSR document is a
   * `renderToReadableStream`, and an open-ended producer would keep rendering
   * into a discarded buffer. The source is cancelled instead, which is what
   * tells it to stop.
   */
  /**
   * Release a body that will never be written: a stream is cancelled, so
   * its source stops and the router learns that its response is over
   * (`server:response:end`).
   */
  protected discardBody(body: unknown): void {
    if (body instanceof Readable) {
      body.destroy();
    } else if (body instanceof ReadableStream) {
      body.cancel().catch(() => undefined);
    }
  }

  protected async stripBody(
    response: ServerResponse,
  ): Promise<{ status: number; headers: Record<string, string> }> {
    const headers = { ...response.headers };
    const body = response.body;

    const declared = Object.keys(headers).some(
      (key) => key.toLowerCase() === "content-length",
    );

    if (!declared) {
      if (typeof body === "string") {
        headers["content-length"] = String(Buffer.byteLength(body));
      } else if (Buffer.isBuffer(body)) {
        headers["content-length"] = String(body.length);
      } else if (body instanceof ArrayBuffer || ArrayBuffer.isView(body)) {
        headers["content-length"] = String(body.byteLength);
      }
    }

    if (body instanceof Readable) {
      body.destroy();
    } else if (body instanceof ReadableStream) {
      await body
        .cancel()
        .catch((error) =>
          this.log.debug("Failed to cancel body for HEAD", error),
        );
    }

    return { status: response.status, headers };
  }

  /**
   * The query string of a raw URL as an object, parsed by hand: faster than
   * `new URL()` and `URLSearchParams`. Empty when there is no query string.
   */
  protected parseQueryString(rawUrl: string): Record<string, string> {
    const qIndex = rawUrl.indexOf("?");
    if (qIndex === -1) {
      return {};
    }

    const qs = rawUrl.slice(qIndex + 1);
    if (!qs) {
      return {};
    }

    const query: Record<string, string> = {};
    let start = 0;
    let eqIdx = -1;

    for (let i = 0; i <= qs.length; i++) {
      const char = i < qs.length ? qs.charCodeAt(i) : 38; // '&' at end

      if (char === 61) {
        // '=': only the FIRST one splits the pair, the way URLSearchParams
        // does on the other runtimes. Taking the last one turned
        // `token=abc==` into the key `token=abc=` with an empty value.
        if (eqIdx === -1) eqIdx = i;
      } else if (char === 38) {
        // '&'
        if (eqIdx !== -1 && eqIdx > start) {
          const key = qs.slice(start, eqIdx);
          const value = qs.slice(eqIdx + 1, i);
          // Only decode if necessary (contains % or +)
          query[this.fastDecode(key)] = this.fastDecode(value);
        } else if (eqIdx === -1 && i > start) {
          // A bare `?flag` with no '='. This used to be dropped entirely,
          // while URLSearchParams on Bun/workerd yields `{ flag: "" }`: the
          // same request reached different handlers on different runtimes.
          query[this.fastDecode(qs.slice(start, i))] = "";
        }
        start = i + 1;
        eqIdx = -1;
      }
    }

    return query;
  }

  /**
   * Fast decode - only calls decodeURIComponent if needed.
   */
  protected fastDecode(str: string): string {
    // Fast path: no encoding needed
    if (str.indexOf("%") === -1 && str.indexOf("+") === -1) {
      return str;
    }
    // Replace + with space before decoding
    try {
      return decodeURIComponent(str.replace(/\+/g, " "));
    } catch {
      return str;
    }
  }

  /**
   * Unix domain socket path the server listens on, or `undefined` when
   * serving over TCP or in serverless mode.
   */
  public get unix(): string | undefined {
    return undefined;
  }

  public get hostname(): string {
    if (this.alepha.isViteDev()) {
      return `http://localhost:${this.alepha.env.SERVER_PORT}`;
    }
    return ""; // no hostname in serverless mode
  }

  /**
   * The origin of a listener, as a URL: an IPv6 host goes between brackets.
   */
  protected toOrigin(
    scheme: "http" | "https",
    host: string,
    port: number | string | undefined,
  ): string {
    const bare = host.includes(":") && !host.startsWith("[");
    return `${scheme}://${bare ? `[${host}]` : host}:${port}`;
  }

  /**
   * `ALEPHA_INSPECT=1` asks for something only a build made with
   * `alepha build --inspect` carries. Without it nothing listens, and silence
   * would read as "on", so the server says so once. `AlephaInspector` marks
   * the container when it is present, enabled or not.
   */
  protected readonly onReadyInspect = $hook({
    on: "ready",
    handler: () => {
      const asked = ["1", "true"].includes(
        String(this.alepha.env.ALEPHA_INSPECT ?? "").toLowerCase(),
      );
      if (asked && !this.alepha.store.get("alepha.inspector.bundled")) {
        this.log.warn(
          "ALEPHA_INSPECT is set, but this build carries no inspector: rebuild with `alepha build --inspect`.",
        );
      }
    },
  });

  /**
   * When a Node.js HTTP request is received from outside. (Vercel, AWS Lambda, etc.)
   */
  protected readonly onNodeRequest = $hook({
    on: "node:request:before",
    handler: (ev) => this.handleNodeRequest(ev),
  });

  /**
   * When a Web (Fetch API) request is received from outside. (Netlify, Cloudflare Workers, etc.)
   */
  protected readonly onWebRequest = $hook({
    on: "web:request:before",
    handler: (ev) => {
      return this.handleWebRequest(ev);
    },
  });

  /**
   * Handle Node.js HTTP request event.
   *
   * Optimized to avoid expensive URL parsing when possible.
   */
  public async handleNodeRequest(
    nodeRequestEvent: NodeRequestEvent,
  ): Promise<void> {
    const { req, res } = nodeRequestEvent;
    const rawUrl = req.url!;
    let { route, params } = this.router.match(`/${req.method}${rawUrl}`);

    // RFC 9110: HEAD is GET without the body. The router keys a route by
    // `/<METHOD><path>`, so nothing registered under `/GET` was ever
    // reachable by a request keyed `/HEAD` - every GET route in every app
    // answered HEAD with 404, `/health` included, which is what most uptime
    // monitors and load balancers check and most of them check with HEAD.
    //
    // A fallback on the MISS rather than a second registration, so a route
    // that declares HEAD for itself still wins, and so the fallback reaches
    // GET and nothing else: HEAD must not become a way to probe a
    // POST-only path.
    const headFallback = !route && req.method === "HEAD";
    if (headFallback) {
      ({ route, params } = this.router.match(`/GET${rawUrl}`));
    }

    if (!route) {
      // Skip if response was already sent (e.g., by Vite middleware)
      if (res.headersSent) {
        return;
      }
      // if no route is found, return basic 404
      // note: you should not use this in production, use a custom 404 page instead by adding a route /*
      res.writeHead(404, { "content-type": "text/plain" });
      res.end("Not Found");
      return;
    }

    const headers = (req.headers ?? {}) as Record<string, string>;
    const method = (req.method?.toUpperCase() ?? "GET") as RouteMethod;

    // P0: Use manual query parsing - much faster than new URL() + URLSearchParams
    const query = this.parseQueryString(rawUrl);

    // The URL is parsed only when something reads it (see
    // NodeServerRequestData): the router matched on the raw string already.
    const request = new NodeServerRequestData({
      method,
      rawUrl,
      base: this.getUrlBase(headers),
      headers,
      params: params ?? {},
      query,
      signal: this.createNodeRequestSignal(res),
      raw: { node: nodeRequestEvent },
    });

    const response = await route
      .handler(request)
      .catch(this.handleInternalError);

    // Skip if response was already sent (e.g., by Vite middleware)
    if (res.headersSent) {
      this.discardBody(response.body);
      return;
    }

    // The client is gone (an aborted request answers 499): nothing to write
    // and nobody to write it to.
    if (res.destroyed) {
      this.discardBody(response.body);
      return;
    }

    if (headFallback) {
      const { status, headers } = await this.stripBody(response);
      res.writeHead(status, headers);
      res.end();
      return;
    }

    // empty body - just send status & headers
    if (!response.body) {
      res.writeHead(response.status, response.headers);
      res.end();
      return;
    }

    // if response.body is string or buffer
    if (typeof response.body === "string" || Buffer.isBuffer(response.body)) {
      // A buffered body knows its length. Without the header, a `writeHead`
      // followed by `end(body)` goes out chunked: framing bytes on every
      // response, and a GET that disagreed with its own HEAD, which does
      // declare the length. Written into the headers object `writeHead`
      // takes, which is cheaper than `res.setHeader` (a second validation
      // pass), except for the frozen shared 500 response.
      if (!("content-length" in response.headers)) {
        const length = String(
          typeof response.body === "string"
            ? Buffer.byteLength(response.body)
            : response.body.length,
        );
        if (Object.isFrozen(response.headers)) {
          res.setHeader("content-length", length);
        } else {
          (response.headers as Record<string, string>)["content-length"] =
            length;
        }
      }
      res.writeHead(response.status, response.headers);
      res.end(response.body);
      return;
    }

    // Any other binary: an `ArrayBuffer`, or a view onto one that is not a
    // `Buffer`. The router's serializer already turns these into a `Buffer`,
    // but a body a hook sets after it ran (`server:response:before`, an error page)
    // arrives as it is, and used to fall through to the 500 at the bottom.
    // `res.end` takes neither an `ArrayBuffer` nor a `DataView`.
    if (
      response.body instanceof ArrayBuffer ||
      ArrayBuffer.isView(response.body)
    ) {
      res.writeHead(response.status, response.headers);
      res.end(this.toBuffer(response.body));
      return;
    }

    // if response.body is node stream
    if (response.body instanceof Readable) {
      res.writeHead(response.status, response.headers);

      // `pipe` forwards no errors: a source that fails mid-stream would just
      // unpipe, leaving the response open forever (client hangs, socket
      // leaks). `pipeline` destroys both ends, so the client sees a truncated
      // response and the connection is released.
      pipeline(response.body, res, (error) => {
        if (error) {
          this.log.warn("Response stream failed", error);
        }
      });
      return;
    }

    // if response.body is web stream
    if (response.body instanceof ReadableStream) {
      const reader = response.body.getReader();
      // The first read starts before the head goes out, and gets until the
      // next `setImmediate` to fail: a source that breaks before its first
      // chunk is answered a 500, while there is still a status to choose. A
      // source that is merely not ready (an SSE stream waiting for its first
      // event) holds the head back by that one turn and no more.
      let read = reader.read();
      const failure = await Promise.race([
        read.then(
          () => undefined,
          (error: unknown) => ({ error }),
        ),
        new Promise<undefined>((resolve) =>
          setImmediate(() => resolve(undefined)),
        ),
      ]);
      if (failure) {
        this.log.error(
          "Response stream failed before its first chunk",
          failure.error,
        );
        reader.releaseLock();
        if (!res.destroyed) {
          res.writeHead(500, { "content-type": "text/plain" });
          res.end(this.internalServerErrorMessage);
        }
        return;
      }
      if (res.destroyed) {
        await reader
          .cancel(new AbortedError("Client disconnected"))
          .catch((error) =>
            this.log.debug("Failed to cancel response stream", error),
          );
        return;
      }

      res.writeHead(response.status, response.headers);
      // Flush headers immediately and disable Nagle's algorithm for streaming.
      // Optional call: a node:http shim may hand out a socket without
      // `setNoDelay` (Deno's did), and calling it anyway turned every SSR
      // page into a 500.
      res.flushHeaders();
      res.socket?.setNoDelay?.(true);

      // A disconnected client never surfaces as an error on the source, so
      // without watching 'close' an open-ended producer ($sse, a proxied
      // event stream) keeps producing into a dead socket forever. Cancelling
      // the reader is what tells it to stop.
      let clientGone = false;
      let onClientGone: () => void = () => {};
      const disconnected = new Promise<void>((resolve) => {
        onClientGone = () => {
          clientGone = true;
          resolve();
        };
      });
      res.once("close", onClientGone);

      // Built once: it was a new promise on every chunk.
      const gone = disconnected.then(() => undefined);

      // The chunks of one burst go out in one write. A server-rendered page
      // arrives as about twenty small chunks, all within one macrotask, and
      // each `res.write` cost a socket write and a chunked-encoding frame of
      // its own. A burst ends when a read is still pending at the next
      // `setImmediate`: what came so far is written then, so a stream that
      // waits (a Suspense boundary, an SSE event) still delivers it at once.
      let pending: Uint8Array[] = [];
      let tick: Promise<"tick"> | undefined;
      const writePending = async () => {
        tick = undefined;
        const chunk =
          pending.length === 1 ? pending[0] : Buffer.concat(pending);
        pending = [];
        // If the internal buffer is full, wait for it to drain
        if (!res.write(chunk)) {
          await Promise.race([
            new Promise<void>((resolve) => res.once("drain", resolve)),
            disconnected,
          ]);
        }
      };

      let failed = false;
      try {
        while (!clientGone) {
          const next = await Promise.race(
            tick ? [read, gone, tick] : [read, gone],
          );

          if (next === "tick") {
            await writePending();
            continue;
          }

          if (!next || next.done) {
            if (pending.length > 0 && !clientGone) await writePending();
            break;
          }

          pending.push(next.value);
          tick ??= new Promise((resolve) =>
            setImmediate(() => resolve("tick")),
          );
          read = reader.read();
        }
      } catch (error) {
        failed = true;
        this.log.error("Error piping response stream", error);
      } finally {
        res.off("close", onClientGone);

        if (clientGone) {
          await reader
            .cancel(new AbortedError("Client disconnected"))
            .catch((error) =>
              this.log.debug("Failed to cancel response stream", error),
            );
        } else {
          reader.releaseLock();
        }

        // A source that failed mid-stream: the headers are out, so the only
        // way left to say the body is broken is to break the connection, as
        // `pipeline` does for a Node stream above. Ending it normally would
        // hand the client a complete-looking response with a truncated body.
        if (failed) {
          res.destroy();
        } else {
          res.end();
        }
      }
      return;
    }

    // not supported response body type

    this.log.error("Unknown response body type:", typeof response.body);
    res.writeHead(500, { "content-type": "text/plain" });
    res.end(this.internalServerErrorMessage);
  }

  /**
   * The signal of a Node.js request: aborted when the response's socket
   * closes before the response finished, which is a client disconnect.
   *
   * `res`, not `req`: since Node 16 `req` emits `close` as soon as its body
   * has been consumed, whether or not the client is still there. A response
   * that completed closes with `writableFinished` set, and aborts nothing.
   */
  protected createNodeRequestSignal(res: NodeRequestEvent["res"]): AbortSignal {
    const controller = new AbortController();
    res.once("close", () => {
      if (!res.writableFinished) {
        controller.abort(new AbortedError("Client disconnected"));
      }
    });
    return controller.signal;
  }

  /**
   * The signal of a Web request, aborted when its client disconnects: Bun
   * aborts the request's own, and workerd does with `enable_request_signal`,
   * which the Cloudflare build writes (#E85).
   */
  protected createWebRequestSignal(req: Request): AbortSignal {
    return req.signal;
  }

  /**
   * Handle Web (Fetch API) request event.
   */
  public async handleWebRequest(ev: WebRequestEvent): Promise<void> {
    const req = ev.req;
    const url = new URL(req.url);
    // Behind a proxy that ends TLS (Bun on a host, behind a tunnel or Caddy)
    // the request arrives as http: the proxy's x-forwarded-proto says what
    // the client used, as `getUrlBase` does for Node. Without it every
    // absolute URL an action builds from `url.origin` (an MCP resource, an
    // OAuth issuer, a callback) points at http.
    if (
      url.protocol === "http:" &&
      req.headers.get("x-forwarded-proto")?.toLowerCase() === "https"
    ) {
      url.protocol = "https:";
    }
    let { route, params } = this.router.match(`/${req.method}${url.pathname}`);

    // See `handleNodeRequest` for why HEAD falls back to GET on a miss.
    const headFallback = !route && req.method === "HEAD";
    if (headFallback) {
      ({ route, params } = this.router.match(`/GET${url.pathname}`));
    }

    if (this.isViteNotFound(req.url, route, params)) {
      return;
    }

    if (!route) {
      // if no route is found, return basic 404
      // note: you should not use this in production, use a custom 404 page instead by adding a route /*
      ev.res = new Response("Not Found", {
        status: 404,
        headers: { "content-type": "text/plain" },
      });
      return;
    }

    const headers: Record<string, string> = {};

    req.headers.forEach((value, key) => {
      headers[key] = value;
    });

    // Optimize: only parse query params if there are any
    const query = url.search
      ? Object.fromEntries(url.searchParams.entries())
      : {};
    const method = (req.method.toUpperCase() ?? "GET") as RouteMethod;
    const request: ServerRequestData = {
      method,
      url,
      headers,
      params: params || {},
      query,
      signal: this.createWebRequestSignal(req),
      raw: { web: ev },
    };

    const response = await route
      .handler(request)
      .catch(this.handleInternalError);

    // A native Response (a proxied WebSocket's 101) goes back untouched.
    if ("native" in response && response.native) {
      ev.res = response.native;
      ev.streamed = true;
      return;
    }

    if (headFallback) {
      const { status, headers } = await this.stripBody(response);
      ev.res = new Response(null, {
        status,
        headers: this.toWebHeaders(headers),
      });
      return;
    }

    const webHeaders = this.toWebHeaders(response.headers);

    // empty body - just send status & headers
    if (!response.body) {
      ev.res = new Response(null, {
        status: response.status,
        headers: webHeaders,
      });
      return;
    }

    // if response.body is string or buffer
    if (typeof response.body === "string") {
      ev.res = new Response(response.body, {
        status: response.status,
        headers: webHeaders,
      });
      return;
    }

    if (Buffer.isBuffer(response.body)) {
      // Use Uint8Array to avoid Buffer pooling issues where .buffer returns
      // the entire underlying ArrayBuffer which may be larger than the actual data
      ev.res = new Response(new Uint8Array(response.body), {
        status: response.status,
        headers: webHeaders,
      });
      return;
    }

    // Any other binary, set by a hook after the router's serializer ran (see
    // `handleNodeRequest`). Copied out like the `Buffer` above, so that only
    // the view's own bytes are sent, never the rest of its backing store.
    if (
      response.body instanceof ArrayBuffer ||
      ArrayBuffer.isView(response.body)
    ) {
      ev.res = new Response(new Uint8Array(this.toBuffer(response.body)), {
        status: response.status,
        headers: webHeaders,
      });
      return;
    }

    // if response.body is node stream
    if (response.body instanceof Readable) {
      ev.streamed = true;
      ev.res = new Response(
        Readable.toWeb(response.body) as unknown as ReadableStream,
        {
          status: response.status,
          headers: webHeaders,
        },
      );
      return;
    }

    // if response.body is web stream
    if (response.body instanceof ReadableStream) {
      ev.streamed = true;
      ev.res = new Response(response.body, {
        status: response.status,
        headers: webHeaders,
      });
      return;
    }

    // not supported response body type
    this.log.error(`Unknown response body type: ${typeof response.body}`);
    ev.res = new Response(this.internalServerErrorMessage, {
      status: 500,
      headers: { "content-type": "text/plain" },
    });
  }

  /**
   * A `Buffer` over the bytes of an `ArrayBuffer` or of a view onto one,
   * without copying them. A view's window is honoured: `view.buffer` alone is
   * the whole backing store, which for a `subarray` is more than the body.
   */
  protected toBuffer(body: ArrayBuffer | ArrayBufferView): Buffer {
    return body instanceof ArrayBuffer
      ? Buffer.from(body)
      : Buffer.from(body.buffer, body.byteOffset, body.byteLength);
  }

  /**
   * Convert response headers to Web API Headers.
   *
   * The `set-cookie` header requires special handling because it's stored
   * as `string[]` (one entry per cookie) but the `Response` constructor
   * would comma-join arrays, which breaks cookie parsing. We use
   * `Headers.append()` to emit each cookie as a separate header.
   */
  protected toWebHeaders(headers: Record<string, string | string[]>): Headers {
    const webHeaders = new Headers();
    for (const [key, value] of Object.entries(headers)) {
      if (Array.isArray(value)) {
        for (const v of value) {
          webHeaders.append(key, v);
        }
      } else {
        webHeaders.set(key, value);
      }
    }
    return webHeaders;
  }

  /**
   * Helper for Vite development mode to let Vite handle (or not) 404.
   */
  protected isViteNotFound(
    url?: string,
    route?: Route,
    params?: Record<string, string>,
  ): boolean {
    if (this.alepha.isViteDev()) {
      if (!route) {
        return true;
      }

      url = url?.split("?")[0];

      if (params?.["*"] && `/${params?.["*"]}` === url) {
        return true;
      }
    }

    return false;
  }
}
