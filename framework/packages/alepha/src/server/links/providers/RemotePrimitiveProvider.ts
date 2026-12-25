import {
  $hook,
  $inject,
  $store,
  Alepha,
  AlephaError,
  type PipelineHandler,
  z,
} from "alepha";
import { DateTimeProvider, type DurationLike } from "alepha/datetime";
import { $logger } from "alepha/logger";
import type { ServiceAccountPrimitive } from "alepha/security";
import {
  BadRequestError,
  HttpClient,
  isHttpError,
  serverApiOptions,
  type RouteMethod,
  ServerReply,
  type ServerRequest,
  type ServerRequestConfigEntry,
  type ServerRoute,
  ServerRouterProvider,
  ServiceUnavailableError,
} from "alepha/server";
import {
  type ProxyForwardedCredential,
  type ProxyPrimitiveOptions,
  ServerProxyProvider,
} from "alepha/server/proxy";

import { $remote, type RemotePrimitive } from "../primitives/$remote.ts";
import {
  type ApiRegistryResponse,
  apiRegistryResponseSchema,
} from "../schemas/apiLinksResponseSchema.ts";
import { type HttpClientLink, LinkProvider } from "./LinkProvider.ts";

export class RemotePrimitiveProvider {
  protected readonly serverApi = $store(serverApiOptions);
  protected readonly alepha = $inject(Alepha);
  protected readonly dateTime = $inject(DateTimeProvider);
  protected readonly proxyProvider = $inject(ServerProxyProvider);
  protected readonly routerProvider = $inject(ServerRouterProvider);
  protected readonly linkProvider = $inject(LinkProvider);
  protected readonly httpClient = $inject(HttpClient);
  protected readonly remotes: Array<ServerRemote> = [];
  protected readonly log = $logger();

  /**
   * The headers of a batch request that say nothing of its entries: they
   * describe its own body, or what its own answer may be.
   */
  protected readonly batchHeaders: readonly string[] = [
    "content-type",
    "content-length",
    "content-encoding",
    "transfer-encoding",
    "upgrade",
    "range",
    "if-range",
    "if-match",
    "if-none-match",
    "if-modified-since",
    "if-unmodified-since",
  ];

  public getRemotes(): ServerRemote[] {
    return this.remotes;
  }

  /**
   * The remotes this server publishes: those declared with `proxy`, whose
   * actions a caller of this server may reach.
   *
   * This is the one rule behind everything a caller can see or call of a
   * remote: the proxy route exists for these remotes only, the registry
   * (`/api/_links`) lists the actions of these remotes only, and the batch
   * route (`/api/_batch`) follows a remote action only through
   * {@link publishedLink}. A remote declared without `proxy` is for this
   * server's own code.
   */
  public getPublishedRemotes(): ServerRemote[] {
    return this.remotes.filter((it) => it.proxy);
  }

  /**
   * Where a published remote has an action, for a call made on behalf of a
   * caller, or nothing when none has it.
   *
   * Read from the registries the remotes already answered. A `noInternal`
   * remote is not read at start, so a name still unknown is looked up on
   * those, with the credentials they are forwarded: once and briefly, since a
   * caller is waiting.
   */
  public async publishedLink(
    name: string,
    headers: Record<string, unknown>,
  ): Promise<PublishedLink | undefined> {
    const known = this.knownPublishedLink(name);
    if (known) {
      return known;
    }

    const remotes = this.batchedRemotes().filter((it) => !it.internal);
    const reads = remotes.map(async (remote): Promise<unknown> => {
      const { authorization } = this.forwardedCredentials(remote, headers);
      try {
        const url = `${remote.url}${LinkProvider.path.apiLinks}`;
        this.learn(
          remote,
          await this.fetchLinksOnce({
            url,
            authorization,
            timeout: [5, "seconds"],
          }),
        );
        return undefined;
      } catch (error) {
        return error;
      }
    });

    let failure: { remote: ServerRemote; error: unknown } | undefined;
    for (const [i, remote] of remotes.entries()) {
      const error = await reads[i];
      const link = remote.actions.get(name);
      if (link) {
        return { remote, link };
      }
      if (error) {
        failure ??= { remote, error };
      }
    }
    if (failure) {
      // A remote that did not answer may be the one that has the action:
      // saying "not found" would be a guess. One that refused the caller (an
      // expired token) is quoted, as its proxy route would.
      const cause = (failure.error as Error).cause;
      if (isHttpError(cause) && cause.status < 500) {
        throw cause;
      }
      throw new ServiceUnavailableError(
        `Remote '${failure.remote.name}' does not answer`,
        { cause: failure.error },
      );
    }
    return undefined;
  }

  /**
   * {@link publishedLink} without asking any remote.
   */
  public knownPublishedLink(name: string): PublishedLink | undefined {
    for (const remote of this.batchedRemotes()) {
      const link = remote.actions.get(name);
      if (link) {
        return { remote, link };
      }
    }
    return undefined;
  }

  /**
   * The published remotes a batched call reaches, last declared first: when
   * two share a name, `/api/_links` publishes the last one's.
   */
  protected batchedRemotes(): ServerRemote[] {
    return this.getPublishedRemotes().toReversed();
  }

  /**
   * Keep where a remote's actions are, from an answer of its registry.
   *
   * An answer lists only what the identity that asked may call, so answers
   * add up: a path is the same for everyone, and the remote itself decides
   * who may call it, as it does on the proxy route.
   */
  protected learn(
    remote: ServerRemote,
    registry: ApiRegistryResponse,
  ): HttpClientLink[] {
    if (registry.prefix != null) {
      remote.prefix = registry.prefix; // monkey patch the prefix, not ideal but works
    }

    // Not validated on the way in: something else may answer at that URL.
    const links = Object.entries(registry.actions ?? {}).map(
      ([name, action]): HttpClientLink => {
        const path = action.path.replace(remote.prefix, "");
        return {
          name,
          path: action.service ? `/${action.service}${path}` : path,
          method: action.method ?? undefined,
          contentType: action.contentType,
          prefix: remote.prefix,
          host: remote.url,
          service: remote.name,
          serviceAccount: remote.serviceAccount,
        };
      },
    );
    for (const link of links) {
      remote.actions.set(link.name, link);
    }
    return links;
  }

  /**
   * Call a published remote's action on behalf of this server's caller, as
   * one entry of a batch. It gets there as a direct call to the proxy route
   * would: through the proxy route's own handler when the proxy changes
   * anything of the request ({@link ServerRemote.intercepted}) or a
   * `$middleware` covers the route, an access check in either included.
   */
  public async followPublished(
    target: PublishedLink,
    config: Partial<ServerRequestConfigEntry>,
    request: ServerRequest,
  ): Promise<unknown> {
    const { remote, link } = target;
    // No URL can carry a "." or ".." segment: it is resolved on the way, so
    // the call would leave the remote's prefix, or be judged by a
    // `beforeRequest` on another path than the action's. No direct call to
    // the route can name one either.
    const path = this.httpClient.pathVariables(link.path, {}, config);
    if (path.split("/").some((it) => it === "." || it === "..")) {
      throw new BadRequestError(
        `Action '${link.name}' cannot take "." or ".." as a path parameter`,
      );
    }

    const method = (link.method ?? "GET").toUpperCase() as RouteMethod;
    const handler = remote.handlers.get(method);
    if (!handler) {
      throw new BadRequestError(
        `Action '${link.name}' has a method its proxy does not serve`,
      );
    }

    // Asked per call: a middleware may be registered after the proxy.
    if (!remote.intercepted && !handler.hasMiddleware) {
      return this.linkProvider.followProxied(
        link,
        config,
        this.forwardedCredentials(remote, request.headers),
      );
    }

    const entry = await this.entryRequest(target, config, request);
    try {
      // A context of its own, as a direct call and a local entry have, with
      // the batch's id: what a middleware puts in it (the current user) must
      // not reach the other entries, which run at the same time. The code
      // around the proxy reads the ambient request too.
      const result = await this.alepha.context.run(() => handler.run(entry), {
        context: this.alepha.context.get("context"),
        "alepha.http.request": entry,
      });
      // A middleware may answer by itself, as the router lets it.
      if (result !== undefined) {
        entry.reply.body = result;
      }
    } finally {
      this.keepCookies(entry, request);
    }
    return this.readReply(entry);
  }

  /**
   * Put an entry's cookies on the batch's own reply, since a browser gets no
   * other response. A refused entry's too, as its route's error carries them.
   */
  protected keepCookies(entry: ServerRequest, request: ServerRequest): void {
    const cookies = entry.reply.headers["set-cookie"];
    delete entry.reply.headers["set-cookie"];
    if (cookies?.length) {
      const own = request.reply.headers["set-cookie"] ?? [];
      request.reply.headers["set-cookie"] = [own, cookies].flat();
    }
  }

  /**
   * The request a direct call to the proxy route would have been, for one
   * entry of the batch `request`: the caller, its headers and its address
   * are the batch's, and what is asked is the entry's.
   */
  protected async entryRequest(
    { remote, link }: PublishedLink,
    config: Partial<ServerRequestConfigEntry>,
    request: ServerRequest,
  ): Promise<ServerRequest> {
    const base = `${this.serverApi.prefix}/${remote.name}`;
    const encoded = await this.httpClient.createRequest({
      host: request.url.origin,
      action: {
        method: link.method,
        prefix: base,
        path: link.path,
        contentType: link.contentType,
        schema: { body: z.any() },
      },
      config,
    });

    const headers = { ...request.headers };
    for (const name of this.batchHeaders) {
      delete headers[name];
    }
    let bytes: ArrayBuffer | undefined;
    if (encoded.body) {
      bytes = await encoded.arrayBuffer();
      headers["content-type"] = encoded.headers.get("content-type") ?? "";
      headers["content-length"] = String(bytes.byteLength);
    }
    // The caller's headers here too, and Cloudflare's `cf`: a hook may read
    // the raw request.
    const web = new Request(encoded.url, {
      method: encoded.method,
      headers,
      body: bytes,
    });
    const cf = (request.raw.web?.req as { cf?: unknown } | undefined)?.cf;
    if (cf) {
      Object.defineProperty(web, "cf", { value: cf });
    }

    const url = new URL(encoded.url);
    // A copy with its own prototype and accessors, not a spread: what is
    // derived from the connection (`ip`, `geo`) lives there.
    const entry: ServerRequest = Object.defineProperties(
      Object.create(Object.getPrototypeOf(request)),
      Object.getOwnPropertyDescriptors(request),
    );
    return Object.assign(entry, {
      method: encoded.method as ServerRequest["method"],
      url,
      headers,
      params: { "*": decodeURIComponent(url.pathname.slice(base.length + 1)) },
      query: Object.fromEntries(url.searchParams),
      body: null,
      metadata: {
        ...request.metadata,
        routePath: `${base}/*`,
        routeMethod: encoded.method,
      },
      reply: new ServerReply(),
      raw: { web: { req: web, ip: request.ip } },
    });
  }

  /**
   * What the proxy left on an entry's reply, read as a client reads the
   * route's response: its data, or its error, thrown.
   */
  protected async readReply(entry: ServerRequest): Promise<unknown> {
    const { reply } = entry;
    // `afterResponse` may have replaced the body with any value a handler
    // may return.
    this.routerProvider.serializeResponse(
      { path: entry.metadata.routePath } as ServerRoute,
      reply,
      "any",
      entry,
    );

    const status = reply.status ?? (reply.body == null ? 204 : 200);
    const bodyless = [101, 204, 205, 304].includes(status);
    return this.httpClient.readResponse(
      new Response(bodyless ? null : reply.body, {
        status,
        headers: reply.headers as Record<string, string>,
      }),
      { method: entry.method, url: entry.url.toString() },
    );
  }

  /**
   * The caller's credentials a published remote receives: of `authorization`
   * and `cookie`, those its `forward` names, by the same rule as its proxy
   * route.
   */
  public forwardedCredentials(
    remote: ServerRemote,
    headers: Record<string, unknown>,
  ): Record<string, string> {
    const credentials: Record<string, unknown> = {};
    for (const name of ["authorization", "cookie"]) {
      if (typeof headers[name] === "string") {
        credentials[name] = headers[name];
      }
    }
    return this.proxyProvider.forwardedHeaders(credentials, remote.forward);
  }

  public readonly configure = $hook({
    on: "configure",
    handler: async () => {
      const remotes = this.alepha.primitives($remote);
      for (const remote of remotes) {
        await this.registerRemote(remote);
      }
    },
  });

  public readonly start = $hook({
    on: "start",
    handler: async () => {
      for (const remote of this.remotes) {
        if (!remote.internal) {
          continue; // skip download links for remotes that are not internal
        }

        const registry = await remote.links({
          authorization: remote.serviceAccount
            ? await this.linkProvider.serviceAuthorization(
                remote.serviceAccount,
              )
            : undefined,
        });

        for (const link of this.learn(remote, registry)) {
          this.linkProvider.registerLink(link);
        }

        this.log.info(`Remote '${remote.name}' OK`, {
          actions: Object.keys(registry.actions).length,
          prefix: remote.prefix,
        });
      }
    },
  });

  public async registerRemote(value: RemotePrimitive): Promise<void> {
    const options = value.options;
    const url = typeof options.url === "string" ? options.url : options.url();
    const linkPath = LinkProvider.path.apiLinks;
    const name = value.name;
    const proxy = typeof options.proxy === "object" ? options.proxy : {};

    const remote: ServerRemote = {
      url,
      name,
      prefix: "/api",
      serviceAccount: options.serviceAccount,
      // A disabled proxy has no route, so its remote is not published.
      proxy: !!options.proxy && !proxy.disabled,
      // The remote authenticates the caller, so its bearer travels (the
      // `$proxy` default sends none). `proxy: { forward }` overrides it.
      forward: proxy.forward ?? ["authorization"],
      internal: !proxy.noInternal,
      intercepted: !!(
        proxy.beforeRequest ||
        proxy.afterResponse ||
        proxy.rewrite ||
        proxy.target ||
        proxy.timeout
      ),
      handlers: new Map(),
      actions: new Map(),
      links: async (opts) => {
        const { authorization } = opts;
        const remoteApi = await this.fetchLinks({
          url: `${url}${linkPath}`,
          authorization,
        });

        this.learn(remote, remoteApi);

        return remoteApi;
      },
    };

    this.remotes.push(remote);

    if (remote.proxy) {
      const route: ProxyPrimitiveOptions = {
        path: `${this.serverApi.prefix}/${name}/*`,
        target: url,
        rewrite: (url) => {
          url.pathname = url.pathname.replace(
            `${this.serverApi.prefix}/${name}`,
            remote.prefix,
          );
        },
        ...proxy,
        // After the spread: the route and the batch read the one list, also
        // when `proxy` spells `forward: undefined`.
        forward: [...remote.forward],
      };
      remote.handlers = this.proxyProvider.createProxy(route);
    }
  }

  /**
   * Fetch a remote's link registry, retrying transient failures.
   *
   * Ten attempts, exponential backoff from one second, capped at ten
   * seconds. This is the one place the framework retries in-process: jobs
   * and queues persist their attempts instead, which is why the former
   * `alepha/retry` module had no other caller.
   *
   * Detached from the caller's signal: the registry is read for a whole
   * identity and cached, so a caller who leaves during the read does not
   * abort it. An abort (the app stopping) is never retried.
   */
  protected fetchLinks(opts: FetchLinksOptions): Promise<ApiRegistryResponse> {
    return this.alepha.context.detachSignal(async () => {
      const attempts = 10;
      for (let attempt = 1; ; attempt++) {
        try {
          return await this.fetchLinksOnce(opts);
        } catch (error) {
          if (attempt >= attempts || this.alepha.context.isAbortError(error)) {
            throw error;
          }
          this.log.warn(`Failed to fetch links, retry (${attempt})...`);
          await this.dateTime.wait(Math.min(1000 * 2 ** (attempt - 1), 10_000));
        }
      }
    });
  }

  protected async fetchLinksOnce(
    opts: FetchLinksOptions,
  ): Promise<ApiRegistryResponse> {
    const { url, authorization, timeout } = opts;
    try {
      const { data } = await this.httpClient.fetch(url, {
        method: "GET",
        headers: new Headers(authorization ? { authorization } : {}),
        schema: { response: apiRegistryResponseSchema },
        ...(timeout ? { timeout } : {}),
      });
      return data;
    } catch (cause) {
      throw new AlephaError(`Failed to fetch links from ${url}`, { cause });
    }
  }
}

// ---------------------------------------------------------------------------------------------------------------------

export interface FetchLinksOptions {
  /**
   * URL to fetch links from.
   */
  url: string;

  /**
   * Authorization header containing access token.
   */
  authorization?: string;

  /**
   * How long one read may take, the HTTP client's own default otherwise.
   */
  timeout?: DurationLike;
}

export interface PublishedLink {
  /**
   * The remote that has the action.
   */
  remote: ServerRemote;

  /**
   * Where the action is on it.
   */
  link: HttpClientLink;
}

export interface ServerRemote {
  /**
   * URL of the remote service.
   */
  url: string;

  /**
   * Name of the remote service.
   */
  name: string;

  /**
   * Expose links as endpoint. It's not only internal.
   */
  proxy: boolean;

  /**
   * The caller's credentials a call through this server carries to the
   * remote, by the proxy route and by the batch route alike.
   */
  forward: readonly ProxyForwardedCredential[];

  /**
   * It's only used inside the application.
   */
  internal: boolean;

  /**
   * Its proxy declares something a plain call to the remote would step
   * over: `beforeRequest`, `afterResponse`, `rewrite`, `target` or
   * `timeout`.
   */
  intercepted: boolean;

  /**
   * The handler of its proxy route for each HTTP method, with the
   * middlewares that cover the route. Empty when it is not published.
   */
  handlers: ReadonlyMap<RouteMethod, PipelineHandler>;

  /**
   * Where each of its actions is, by name, from the registries it answered.
   */
  actions: Map<string, HttpClientLink>;

  /**
   * Links fetcher.
   */
  links: (args: { authorization?: string }) => Promise<ApiRegistryResponse>;

  /**
   * The credential of a call this server's own code makes to the remote
   * when the call carries no authorization of its own.
   */
  serviceAccount?: ServiceAccountPrimitive;

  /**
   * Prefix for the remote service links.
   */
  prefix: string;
}
