import { $hook, $inject, $store, Alepha, AlephaError } from "alepha";
import { DateTimeProvider, type DurationLike } from "alepha/datetime";
import { $logger } from "alepha/logger";
import type { ServiceAccountPrimitive } from "alepha/security";
import {
  HttpClient,
  isHttpError,
  serverApiOptions,
  ServiceUnavailableError,
} from "alepha/server";
import {
  type ProxyForwardedCredential,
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
  protected readonly linkProvider = $inject(LinkProvider);
  protected readonly httpClient = $inject(HttpClient);
  protected readonly remotes: Array<ServerRemote> = [];
  protected readonly log = $logger();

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
   *
   * A `noInternal` remote whose proxy has code of its own around the request
   * is left out: a batched call does not run it, and an access check in
   * `beforeRequest` must not be stepped over. It answers on its route alone.
   */
  protected batchedRemotes(): ServerRemote[] {
    return this.getPublishedRemotes()
      .filter((it) => it.internal || !it.intercepted)
      .toReversed();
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
        proxy.rewrite
      ),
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
      this.proxyProvider.createProxy({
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
      });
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
   * Its proxy runs code of its own around a request (`beforeRequest`,
   * `afterResponse`, `rewrite`).
   */
  intercepted: boolean;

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
