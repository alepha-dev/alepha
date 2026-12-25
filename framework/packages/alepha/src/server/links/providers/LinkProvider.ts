import {
  $inject,
  $store,
  Alepha,
  AlephaError,
  type Async,
  type RuntimeRuleOverrides,
  z,
} from "alepha";
import { CryptoProvider } from "alepha/crypto";
import { DateTimeProvider } from "alepha/datetime";
import { $logger } from "alepha/logger";
import type { SecureOptions, ServiceAccountPrimitive } from "alepha/security";
import {
  type ActionPrimitive,
  type ClientRequestEntry,
  type ClientRequestOptions,
  type ClientRequestResponse,
  type FetchResponse,
  HttpClient,
  type HttpError,
  isHttpError,
  type RequestConfigSchema,
  ServerReply,
  type ServerRequest,
  type ServerRequestConfigEntry,
  type ServerResponseBody,
  type SseConfigSchema,
  type SseEventData,
  SseFetchResponse,
  type SsePrimitive,
  type SseRequestEntry,
} from "alepha/server";

import { linkOptionsAtom } from "../atoms/linkOptionsAtom.ts";
import { ActionForbiddenError } from "../errors/ActionForbiddenError.ts";
import { ActionNotFoundError } from "../errors/ActionNotFoundError.ts";
import { ActionRegistryError } from "../errors/ActionRegistryError.ts";
import {
  type ApiRegistryResponse,
  apiRegistryResponseSchema,
} from "../schemas/apiLinksResponseSchema.ts";
import { BatchCollector } from "../services/BatchCollector.ts";
import { ScopeGrantsProvider } from "./ScopeGrantsProvider.ts";

/**
 * Browser, SSR friendly, service to handle links.
 */
export class LinkProvider {
  /**
   * Stable id, so a container loaded in another module graph (the build's)
   * can reach this provider by name.
   */
  public static readonly id: string = "alepha.server.links.LinkProvider";

  public static readonly path = {
    apiLinks: "/api/_links",
  } as const;

  protected readonly log = $logger();
  protected readonly alepha = $inject(Alepha);
  protected readonly httpClient = $inject(HttpClient);
  protected readonly dateTime = $inject(DateTimeProvider);
  protected readonly crypto = $inject(CryptoProvider);
  protected readonly scopeGrants = $inject(ScopeGrantsProvider);

  // Server-side: all registered links (local + remote), keyed by name
  protected serverLinkStore = new Map<string, HttpClientLink>();

  /**
   * Registrations waiting for the first read of the server links (#Q3396):
   * building the links list at configure costs every cold start, and only a
   * fetch reads it.
   */
  protected deferredRegistrations: Array<() => void> = [];

  /**
   * Run `register` the first time anything reads the server links, instead
   * of now. Safe under concurrent first reads: it runs once.
   */
  public deferRegistration(register: () => void): void {
    this.deferredRegistrations.push(register);
  }

  /**
   * Runs the deferred registrations now: what a build calls to see a
   * duplicate action name fail.
   */
  public buildServerLinks(): void {
    while (this.deferredRegistrations.length > 0) {
      const pending = this.deferredRegistrations;
      this.deferredRegistrations = [];
      for (let i = 0; i < pending.length; i++) {
        try {
          pending[i]();
        } catch (error) {
          // Back in the queue, with what had not run yet (#Q3483): the next
          // read retries and fails as loudly, never serving a map this
          // build left half done.
          this.deferredRegistrations.unshift(...pending.slice(i));
          throw error;
        }
      }
    }
  }

  /**
   * Whether a link with a local handler is already registered under `name`,
   * read without running the deferred registrations.
   */
  public hasLocalLink(name: string): boolean {
    return !!this.serverLinkStore.get(name)?.handler;
  }

  protected get serverLinkMap(): Map<string, HttpClientLink> {
    this.buildServerLinks();
    return this.serverLinkStore;
  }

  // Browser/SSR: parsed from the registry response
  protected actionMap = new Map<string, HttpClientLink>();

  /**
   * Each action's required permissions, as the registry stated them.
   *
   * Static per action rather than per user, so it costs nothing per request
   * and leaks nothing: the caller can already see the action, and the server
   * pruned the ones they may not call at all. What this adds is the second
   * question - whether the permission holds in the SCOPE being rendered - and
   * {@link ScopeGrantsProvider} is what answers it.
   */
  protected actionPermissions = new Map<string, string[]>();

  /**
   * One parsed registry per remote, keyed by {@link registryKey}.
   *
   * ⚠️ A remote registry cannot share the two stores above, and that is the
   * whole reason this exists. Writing it into `alepha.server.request.apiLinks`
   * resolves to nothing outside a browser: the non-browser branch of
   * {@link links} maps registry names back onto `serverLinkMap` and keeps only
   * what it finds there, and in a CLI `serverLinkMap` is empty. Everything
   * would look wired up and nothing would resolve.
   *
   * Keyed rather than a single slot so a process talking to two Alepha apps
   * does not have one evict the other.
   */
  protected remoteLinks = new Map<string, RemoteRegistry>();
  protected permissions = new Set<string>();
  /**
   * Action names the server reported as existing but not callable by this
   * caller (see `restricted` in apiRegistryResponseSchema). Populated only
   * for authenticated callers.
   */
  protected restricted = new Set<string>();
  protected lastLoadedRegistry: ApiRegistryResponse | null = null;

  // Browser-only: batch collector for coalescing multiple calls
  protected batchCollector?: BatchCollector;

  protected readonly options = $store(linkOptionsAtom);

  /**
   * The credential host-less browser calls carry once the container names a
   * default origin. See {@link setDefaultAuthorization}.
   */
  protected defaultAuthorization?: () => Async<string | undefined>;

  /**
   * Install the credential every host-less browser call sends to the default
   * origin ({@link linkOptionsAtom} `hostname`), the registry fetch included.
   *
   * A thunk, awaited per request, so a refreshed token is the one sent. It
   * only ever reaches the default origin: a client whose scope or call names
   * a hostname of its own never inherits it, and with no default origin it is
   * never read. Pass nothing to remove it.
   */
  public setDefaultAuthorization(
    thunk?: () => Async<string | undefined>,
  ): void {
    this.defaultAuthorization = thunk;
  }

  /**
   * The origin host-less browser calls go to, when the container names one.
   *
   * In a plain browser the page's own origin is the API and every host-less
   * call is relative. A native shell runs on `capacitor://localhost` or
   * `https://localhost`, which serves nothing but the shell, so it names the
   * API's origin here. Precedence is the call's hostname, then the client's
   * scope, then this default.
   *
   * Browser only. On the server a host-less link is a local handler, and a
   * default origin there would turn in-process calls into network ones.
   */
  public defaultOrigin(): string | undefined {
    const hostname = this.options.hostname;
    if (!hostname || !this.alepha.isBrowser()) {
      return undefined;
    }
    return this.normalizeHost(hostname);
  }

  /**
   * Where this process serves its own actions, when it serves any. See
   * {@link setOwnServer}.
   */
  protected ownServer?: OwnServer;

  /**
   * Say where this process listens, so an HTTP call to one of its own
   * actions (`action.fetch()`) has an address to go to.
   *
   * Installed by `ServerLinksProvider`, the half that serves: a process that
   * only calls (a CLI, a script) has no address of its own, and must not
   * bind one to find out. Its fields are read per call, never copied: a port
   * `0` is known only once the server listens.
   */
  public setOwnServer(server: OwnServer): void {
    this.ownServer = server;
  }

  /**
   * The default credential, resolved for one request to the default origin.
   */
  protected async resolveDefaultAuthorization(): Promise<string | undefined> {
    return (await this.defaultAuthorization?.()) || undefined;
  }

  /**
   * The `authorization` header of a service account: its access token as a
   * bearer. A value that already names its scheme (`Basic ...`, `DPoP ...`,
   * `Bearer ...`) is sent as it is.
   */
  public async serviceAuthorization(
    account: ServiceAccountPrimitive,
  ): Promise<string> {
    const token = await account.token();
    return /^[A-Za-z][\w.+~-]* +\S/.test(token) ? token : `Bearer ${token}`;
  }

  /**
   * Get applicative links registered on the server.
   * This does not include lazy-loaded remote links.
   */
  public getServerLinks(): HttpClientLink[] {
    if (this.alepha.isBrowser()) {
      this.log.warn(
        "Getting server links in the browser is not supported. Use `fetchLinks` to get links from the server.",
      );
      return [];
    }

    return [...this.serverLinkMap.values()];
  }

  /**
   * Register a new link for the application.
   */
  public registerLink(link: HttpClientLink): void {
    if (this.alepha.isBrowser()) {
      this.log.warn(
        "Registering links in the browser is not supported. Use `fetchLinks` to get links from the server.",
      );
      return;
    }

    if (!link.handler && !link.host) {
      throw new AlephaError(
        "Can't create link - 'handler' or 'host' is required",
      );
    }

    // Detect duplicate local actions (programming error)
    const existing = this.serverLinkMap.get(link.name);
    if (existing?.handler && link.handler) {
      throw new AlephaError(
        `Duplicate action name "${link.name}". Each action must have a unique name.`,
      );
    }

    // A remote never shadows a local action, whichever registers first: the
    // name answers with this server's own handler.
    const remote = link.handler
      ? existing
      : existing?.handler
        ? link
        : undefined;
    if (remote) {
      this.log.warn(
        `Action "${link.name}" of remote '${remote.service ?? remote.host}' has the name of a local action and is not reachable by that name: the local action answers`,
      );
      if (!link.handler) {
        return;
      }
    }

    this.serverLinkMap.set(link.name, link);
  }

  /**
   * Load the registry response into internal stores (actionMap,
   * actionPermissions, permissions, restricted).
   * Called when storing from atom/fetch/SSR.
   */
  protected loadRegistry(registry: ApiRegistryResponse): void {
    this.lastLoadedRegistry = registry;
    this.permissions.clear();
    this.actionMap.clear();
    this.actionPermissions.clear();
    this.restricted.clear();

    for (const [name, action] of Object.entries(registry.actions)) {
      if (action.permissions?.length) {
        this.actionPermissions.set(name, action.permissions);
      }

      this.actionMap.set(name, {
        name,
        path: action.path,
        kind: action.kind,
        method: action.method,
        contentType: action.contentType,
        service: action.service,
        // The registry states the prefix its paths are relative to, and
        // `followRemote` falls back to "/api" without it, so dropping it here
        // silently addressed every registry-derived link as if the server ran
        // on the default. Left undefined when the registry omits it, which is
        // the same fallback as before.
        prefix: registry.prefix,
      });
    }

    if (registry.permissions) {
      for (const p of registry.permissions) {
        this.permissions.add(p);
      }
    }

    if (registry.restricted) {
      for (const name of registry.restricted) {
        this.restricted.add(name);
      }
    }
  }

  public get links(): HttpClientLink[] {
    // Untracked (#E78): resolving which link a call goes to is routing. An
    // in-process call is judged by what its action reads (its own guards),
    // not by the registry lookup on the way. `can()` stays tracked: a page
    // that shows a button only to who may use it is personal.
    const registry = this.alepha.store.getUntracked(
      "alepha.server.request.apiLinks",
    );

    if (registry) {
      if (this.alepha.isBrowser()) {
        // Browser side: use the parsed action map
        // Reload when registry changes (e.g. after login provides new authenticated links)
        if (this.actionMap.size === 0 || registry !== this.lastLoadedRegistry) {
          this.loadRegistry(registry);
        }
        return [...this.actionMap.values()];
      }

      // SSR side: map registry actions back to full server links
      const links: HttpClientLink[] = [];
      for (const name of Object.keys(registry.actions)) {
        const originalLink = this.serverLinkMap.get(name);
        if (originalLink) {
          links.push(originalLink);
        }
      }
      return links;
    }

    return [...this.serverLinkMap.values()];
  }

  /**
   * Force a refresh of the registry.
   *
   * With a `hostname` on the scope this targets that remote and parses into
   * {@link remoteLinks}. Without one it is what it has always been: the
   * browser's own registry, written to the store slot SSR hydrates from.
   *
   * The two must not converge. The local path owns the store slot, the ETag
   * cache, `permissions` and `restricted`; a remote fetch that touched any of
   * them would overwrite the caller's own registry with someone else's.
   */
  public async fetchLinks(scope: ClientScope = {}): Promise<HttpClientLink[]> {
    if (scope.hostname) {
      const resolved = await this.resolveScope(scope);
      const host = this.normalizeHost(scope.hostname);
      const registry = await this.fetchRemoteRegistry(
        host,
        await this.registryKey(host, resolved),
        resolved,
      );
      return [...registry.links.values()];
    }

    // With a default origin the registry comes from it, with its credential:
    // `/api/_links` prunes what an anonymous caller may not call.
    const origin = this.defaultOrigin();
    const headers = new Headers();
    const authorization = origin
      ? await this.resolveDefaultAuthorization()
      : undefined;
    if (authorization) {
      headers.set("authorization", authorization);
    }

    const { data } = await this.httpClient.fetch(
      `${origin ?? ""}${LinkProvider.path.apiLinks}`,
      {
        method: "GET",
        headers,
        schema: {
          response: apiRegistryResponseSchema,
        },
      },
    );

    this.alepha.store.set("alepha.server.request.apiLinks", data);
    this.loadRegistry(data);

    return [...this.actionMap.values()];
  }

  /**
   * The remote's registry, fetched on first use and held until it goes stale.
   *
   * Staleness is a TTL rather than a refetch per call because `/api/_links`
   * emits an ETag and {@link HttpClient} revalidates with `if-none-match`, so
   * an expired entry costs a 304 rather than a payload.
   */
  protected async remoteRegistry(
    scope: ResolvedClientScope,
  ): Promise<RemoteRegistry> {
    const host = this.normalizeHost(scope.hostname as string);
    const key = await this.registryKey(host, scope);
    const cached = this.remoteLinks.get(key);

    if (
      cached &&
      this.dateTime.nowMillis() - cached.fetchedAt <
        this.options.remoteRegistryTtl * 1000
    ) {
      return cached;
    }

    return await this.fetchRemoteRegistry(host, key, scope);
  }

  /**
   * What identifies one cached registry.
   *
   * ⚠️ Not the host alone. `/api/_links` filters its answer by caller, so a
   * host-only key serves one caller's action set to another: an anonymous
   * fetch's registry, missing every `$secure` action, answered to a caller who
   * is signed in and allowed.
   *
   * The fingerprint, never the material. This map lives for the life of the
   * process and turns up in a heap dump, in a debugger, and in any log that
   * prints its keys.
   */
  protected async registryKey(
    host: string,
    scope: ResolvedClientScope,
  ): Promise<string> {
    const material = [...this.scopeHeaders(scope).entries()]
      .map(([name, value]) => `${name}=${value}`)
      .sort()
      .join("");

    if (!material) {
      return host;
    }

    // Escapes, not literal control bytes: a raw NUL in the source makes the
    // whole file binary to grep, git-diff and code search, which then
    // silently return nothing for it.
    return `${host}\u0000${await this.hash(material)}`;
  }

  protected hash(material: string): Promise<string> {
    return this.crypto.hash(material);
  }
  /**
   * The headers a scope contributes, credential included.
   *
   * `headers` sits below `authorization` (see {@link followRemote} for the
   * whole ladder), so naming both is not ambiguous: the dedicated field wins.
   */
  protected scopeHeaders(scope: ResolvedClientScope): Headers {
    const headers = new Headers();

    for (const [name, value] of Object.entries(scope.headers ?? {})) {
      headers.set(name, value);
    }

    if (scope.authorization) {
      headers.set("authorization", scope.authorization);
    }

    return headers;
  }

  /**
   * One scope and one call's options, merged the same way for all three call
   * shapes {@link createVirtualAction} builds.
   *
   * ⚠️ The four `ClientScope` fields are read, not just spread. A scope may be
   * a class instance whose `hostname` is a **prototype getter** - which is
   * exactly what `ServerProvider` is, and what `$remote.spec.ts` passes - and
   * a spread copies own enumerable properties only. Such a scope would resolve
   * as if it named no host at all: a silent fall back to the local registry,
   * ending in a relative URL and `ERR_INVALID_URL`.
   *
   * The spread stays underneath so anything else a caller hangs on its scope
   * object still travels, as it always has.
   */
  protected mergeScope(
    scope: ClientScope,
    options: ClientRequestOptions & ClientScope,
  ): ClientRequestOptions & ClientScope {
    return {
      ...scope,
      ...options,
      service: options.service ?? scope.service,
      hostname: options.hostname ?? scope.hostname,
      authorization: options.authorization ?? scope.authorization,
      headers: options.headers ?? scope.headers,
    };
  }

  /**
   * The scope as a request can use it: the credential thunk awaited.
   *
   * Awaited per request and never cached. A device-flow token refreshes, and a
   * long-running process would otherwise pin whatever the first call happened
   * to see at construction, working for an hour and then failing for good.
   */
  protected async resolveScope<T extends ClientScope>(
    scope: T,
  ): Promise<T & ResolvedClientScope> {
    const { authorization } = scope;

    if (typeof authorization !== "function") {
      return scope as T & ResolvedClientScope;
    }

    return { ...scope, authorization: await authorization() };
  }

  /**
   * An origin, or a refusal.
   *
   * A hostname carrying a path is rejected rather than quietly trimmed: a
   * caller who wrote `https://api.example.com/v1` means those requests to go
   * under `/v1`, and the registry's own `prefix` is what actually decides that.
   * Trimming would silently send them somewhere else.
   */
  protected normalizeHost(hostname: string): string {
    let url: URL;
    try {
      url = new URL(hostname);
    } catch {
      throw new AlephaError(
        `Invalid hostname "${hostname}" - an absolute URL is required, e.g. "https://api.example.com".`,
      );
    }

    if (url.pathname !== "/" || url.search || url.hash) {
      throw new AlephaError(
        `Invalid hostname "${hostname}" - expected an origin with no path, query or fragment. The remote's own api prefix comes from its registry.`,
      );
    }

    return url.origin;
  }

  protected async fetchRemoteRegistry(
    host: string,
    key: string,
    scope: ResolvedClientScope,
  ): Promise<RemoteRegistry> {
    let data: ApiRegistryResponse;

    try {
      ({ data } = await this.httpClient.fetch(
        `${host}${LinkProvider.path.apiLinks}`,
        {
          method: "GET",
          // ⚠️ The credential belongs on THIS request, not only on the calls
          // that follow. `/api/_links` prunes every action the caller may not
          // invoke, so an anonymous fetch omits all of them, and the failure
          // is `Action not found` for a route that plainly exists and that the
          // caller is plainly allowed to call. That is the single most
          // confusing way this can be half-built.
          headers: this.scopeHeaders(scope),
          schema: {
            response: apiRegistryResponseSchema,
          },
        },
      ));
    } catch (cause) {
      // Named, and not swallowed. A process may hold several remotes, so a
      // bare fetch failure says nothing about which one is down, and falling
      // back to an empty registry would turn a reachability problem into
      // `Action not found` on every call, which reads as a permission or
      // routing bug and sends the reader looking in the wrong place.
      throw new ActionRegistryError(
        { host, url: `${host}${LinkProvider.path.apiLinks}` },
        { cause },
      );
    }

    const registry: RemoteRegistry = {
      links: new Map(),
      restricted: new Set(data.restricted ?? []),
      fetchedAt: this.dateTime.nowMillis(),
    };

    for (const [name, action] of Object.entries(data.actions)) {
      registry.links.set(name, {
        name,
        // Composed once, here, rather than at every call. `followRemote` only
        // prepends the service for a hostless link (the browser's case), so a
        // remote's proxied action would otherwise lose the segment that
        // addresses it on that remote.
        path: action.service ? `/${action.service}${action.path}` : action.path,
        kind: action.kind,
        method: action.method,
        contentType: action.contentType,
        service: action.service,
        prefix: data.prefix,
        host,
      });
    }

    this.remoteLinks.set(key, registry);

    return registry;
  }

  /**
   * Create a virtual client that can be used to call actions.
   *
   * Use js Proxy under the hood.
   *
   * A scope naming a `hostname` yields a {@link RemoteVirtualClient}, which is
   * the same surface minus `$sse`.
   *
   * ⚠️ Overloads rather than a conditional return type, and it has to be that
   * way. Every caller writes `client<Controller>(scope)` with the controller
   * given explicitly, and TypeScript has no partial type-argument inference: a
   * second parameter would silently fall back to its default instead of being
   * inferred from the argument, and the narrowing would never fire. Overload
   * resolution reads the argument, so it works with an explicit `T`.
   *
   * A scope typed only as `ClientScope` says `hostname?: string`, which matches
   * neither overload's remote form - it keeps the full surface, and the runtime
   * refusal in `getRemoteLinkByName` is what catches an SSE call there.
   */
  public client<T extends object>(
    scope: ClientScope & { hostname: string },
  ): RemoteVirtualClient<T>;
  public client<T extends object>(scope?: ClientScope): HttpVirtualClient<T>;
  public client<T extends object>(
    scope: ClientScope = {},
  ): HttpVirtualClient<T> {
    return new Proxy<HttpVirtualClient<T>>({} as HttpVirtualClient<T>, {
      get: (_, prop) => {
        if (typeof prop !== "string") {
          return;
        }

        return this.createVirtualAction<RequestConfigSchema>(prop, scope);
      },
      // The proxy answers every property the same way; which of the two
      // surfaces a caller may reach is decided by the overloads above.
    });
  }

  /**
   * Check if a link with the given name exists or a permission matches.
   *
   * Action names never contain colons. Permission names always do.
   * - `can("getUsers")` → O(1) map lookup
   * - `can("admin:*")` → wildcard match against permissions set
   * - `can("admin:user:read")` → O(1) set lookup
   */
  public can(name: string): boolean {
    // Ensure the registry parsed from the store (actions + permissions) is
    // loaded. On SSR the `links` getter only calls `loadRegistry` in the
    // browser branch, so `this.permissions` would otherwise stay empty and
    // every permission check would (wrongly) fail, making `has()`-gated UI
    // render differently on the server than on the client (hydration drift).
    const registry = this.alepha.store.get("alepha.server.request.apiLinks");
    if (registry && registry !== this.lastLoadedRegistry) {
      this.loadRegistry(registry);
    }

    // Action check: O(1) map lookup
    //
    // ⚠️ All three branches answer "the action exists", and all three have to
    // narrow by scope. Filtering only the first would make SSR and the client
    // disagree, which is the hydration drift the comment above exists to
    // prevent.
    if (this.actionMap.size > 0) {
      if (this.actionMap.has(name)) return this.scopeAllows(name);
    } else {
      // Fallback for server-side where actionMap may not be populated
      if (this.serverLinkMap.has(name)) return this.scopeAllows(name);
      // Also check links getter (for SSR with atom)
      if (this.links.some((link) => link.name === name))
        return this.scopeAllows(name);
    }

    // Permission check: wildcard matching
    if (name.includes(":")) {
      if (name.endsWith("*")) {
        const prefix = name.slice(0, -1);
        for (const p of this.permissions) {
          if (p.startsWith(prefix)) return true;
        }
        return false;
      }
      return this.permissions.has(name);
    }

    return false;
  }

  /**
   * The second half of {@link can}, for an action that exists.
   *
   * Answers true whenever there is nothing to narrow by: an action naming no
   * permission, or a viewer who is not inside a scope. Only a scope that
   * answers, on an action that names permissions, can turn a `true` into a
   * `false` - which is what keeps an application with no
   * {@link ScopeGrantsProvider} substituted byte-identical to before.
   */
  protected scopeAllows(name: string): boolean {
    const required = this.permissionsOfAction(name);

    if (!required?.length) {
      return true;
    }

    const held = this.scopeGrants.current();

    // `undefined` is "no scope", NOT "no permissions". An empty array is the
    // second, and hides everything.
    if (!held) {
      return true;
    }

    return required.every((permission) =>
      held.some(
        (granted) =>
          granted === permission ||
          (granted.endsWith("*") &&
            permission.startsWith(granted.slice(0, -1))),
      ),
    );
  }

  /**
   * The permissions an action requires, from whichever side of the wire this
   * process is on.
   *
   * The registry states them in the browser; on the server the action's own
   * `$secure` options are right there, and the registry may never have been
   * built at all (SSR reads `serverLinkMap` directly).
   */
  protected permissionsOfAction(name: string): string[] | undefined {
    const fromRegistry = this.actionPermissions.get(name);
    if (fromRegistry) {
      return fromRegistry;
    }

    const link = this.serverLinkMap.get(name);
    return link ? this.permissionsOfLink(link) : undefined;
  }

  /**
   * The permission strings a link's `$secure` options name, normalized.
   *
   * `SecureOptions.permissions` accepts a string or a `{ group, name }`
   * object, and `$owns({ requires })` folds its own into the same list - so
   * this is the one place that turns either spelling into the `group:name`
   * form the registry publishes and the client compares against.
   */
  public permissionsOfLink(link: HttpClientLink): string[] | undefined {
    const secured = link.secured;

    if (!secured || secured === true || !secured.permissions?.length) {
      return undefined;
    }

    return secured.permissions.map((permission) =>
      typeof permission === "string"
        ? permission
        : permission.group
          ? `${permission.group}:${permission.name}`
          : permission.name,
    );
  }

  /**
   * Resolve a link by its name and call it.
   * - If link is local, it will call the local handler.
   * - If link is remote, it will make a fetch request to the remote server.
   */
  public async follow(
    name: string,
    config: Partial<ServerRequestConfigEntry> = {},
    scope: ClientRequestOptions & ClientScope = {},
  ): Promise<any> {
    // Once, here, for both the link resolution and the request that follows.
    // The logger redacts `authorization` anywhere in a payload, so tracing the
    // resolved scope does not print the credential.
    const options = await this.resolveScope(scope);

    this.log.trace("Following link", { name, config, options });
    const link = await this.getLinkByName(name, options);

    // if a handler is defined, use it (ssr)
    if (link.handler && !options.request) {
      this.log.trace("Local link found", { name });
      return link.handler(
        {
          method: link.method,
          url: new URL(`http://localhost${link.path}`),
          query: config.query ?? {},
          body: config.body ?? {},
          params: config.params ?? {},
          headers: config.headers ?? {},
          metadata: {},
          reply: new ServerReply(),
        } as Partial<ServerRequest> as ServerRequest,
        options,
      );
    }

    this.log.trace("Remote link found", {
      name,
      host: link.host,
      service: link.service,
    });

    // A `$sse` is a stream, never batched and never read whole: the
    // response body is handed to an `SseFetchResponse` as it arrives.
    if (link.kind === "sse") {
      return this.followStream(link, config, options);
    }

    // Browser-only: use batch collector for calls without explicit host.
    //
    // Not with a default origin: `BatchCollector` posts to a relative
    // `/api/_batch`, which in a native shell is the WebView's own origin.
    // Calls to a default origin are not batched.
    if (
      this.options.batch &&
      this.alepha.isBrowser() &&
      !link.host &&
      !this.defaultOrigin() &&
      this.isBatchable(config, options)
    ) {
      this.batchCollector ??= this.alepha.inject(BatchCollector);
      // The route and options a direct call hands `client:request:before`:
      // the batch runs that hook for the call, so what it adds is sent.
      const { action, forwarded } = await this.prepareRemote(link, options);
      return this.batchCollector
        .add({
          action: name,
          params: config.params,
          query: config.query,
          body: config.body,
          signal: options.request?.signal ?? undefined,
          route: action,
          options: forwarded,
          directCall: () =>
            this.followRemote(link, config, options).then((r) => r.data),
        })
        .catch((error) => this.failedAction(link, error));
    }

    return this.followRemote(link, config, options).then(
      (response) => response.data,
      (error) => this.failedAction(link, error),
    );
  }

  /**
   * Rethrow the error of a failed call, naming the action on it
   * (`HttpError.action`), so a crash report says which action failed rather
   * than only its status. The path is the route pattern a direct call
   * requests, prefix included: never the concrete URL, which carries ids.
   *
   * An HTTP error is named, and so is a call that got no response at all:
   * `fetch` rejects with a `TypeError` then ("Failed to fetch"), which says
   * nothing of the call. It keeps its type and its message, since
   * `isNetworkError` (`alepha/react`) knows a network failure by both.
   *
   * One error object can reach several callers: the deduped callers of one
   * call share it, and so does every entry of a batch whose request itself
   * failed (a 502 in front of the server). A caller of another action gets a
   * copy carrying its own name, so no report is filed under a neighbour's.
   */
  // #Q4404: a browser 5xx report said only "Internal Server Error".
  protected failedAction(link: HttpClientLink, error: unknown): never {
    const unanswered = error instanceof Error && error.name === "TypeError";
    if (!isHttpError(error) && !unanswered) throw error;
    const failed = error as Error & Pick<HttpError, "action">;
    const action = {
      name: link.name,
      method: (link.method ?? "GET").toUpperCase(),
      path: `${link.prefix ?? "/api"}${!link.host && link.service ? `/${link.service}` : ""}${link.path}`,
    };
    if (!failed.action) {
      failed.action = action;
      throw failed;
    }
    if (failed.action.name === action.name) throw failed;
    // Own properties copied (message, stack, data, cause), prototype kept,
    // so `instanceof` and `status` hold on the copy.
    const copy = Object.assign(
      Object.create(Object.getPrototypeOf(failed)),
      failed,
      {
        message: failed.message,
        stack: failed.stack,
        cause: failed.cause,
      },
    ) as typeof failed;
    copy.action = action;
    throw copy;
  }

  /**
   * Whether a call may join a batch: only one that sends nothing but an
   * action name with `params`, `query` and `body`, which is all a batch
   * entry carries.
   *
   * A call with headers of its own (`config.headers`, the scope's `headers`
   * or `authorization`) or with a request option that changes what is sent
   * (`options.request` headers, credentials, cache and the like) goes out as
   * its own request, where they travel. An abort signal changes nothing that
   * is sent: such a call is batched, and {@link BatchCollector} rejects it
   * when its signal aborts.
   */
  protected isBatchable(
    config: Partial<ServerRequestConfigEntry>,
    options: ClientRequestOptions & ResolvedClientScope,
  ): boolean {
    if (Object.keys(config.headers ?? {}).length > 0) {
      return false;
    }
    if (options.headers || options.authorization) {
      return false;
    }
    const { signal: _signal, ...sent } = options.request ?? {};
    return Object.values(sent).every((value) => value === undefined);
  }

  /**
   * Call a published remote link on behalf of this server's caller, as the
   * remote's proxy route does: the request carries `headers` (the caller's
   * credentials the proxy forwards) and nothing this server holds, neither
   * the ambient request's authorization nor the remote's service account.
   */
  public async followProxied(
    link: HttpClientLink,
    config: Partial<ServerRequestConfigEntry>,
    headers: Record<string, string>,
  ): Promise<any> {
    const { action, host, forwarded } = await this.prepareRemote(
      link,
      { request: { headers } },
      false,
    );
    const response = await this.httpClient.fetchAction({
      host,
      config,
      options: forwarded,
      action: action,
    });
    return response.data;
  }

  protected createVirtualAction<T extends RequestConfigSchema>(
    name: string,
    scope: ClientScope = {},
  ): VirtualAction<T> {
    const $: VirtualAction<T> = async (
      config: any = {},
      options: ClientRequestOptions = {},
    ) => {
      return this.follow(name, config, this.mergeScope(scope, options));
    };

    Object.defineProperty($, "name", {
      value: name,
      writable: false,
    });

    $.run = async (config: any = {}, options: ClientRequestOptions) => {
      return this.follow(name, config, this.mergeScope(scope, options ?? {}));
    };

    $.fetch = async (config: any = {}, options: ClientRequestOptions = {}) => {
      // Merged the way `$` and `$.run` merge it. This used the scope to
      // resolve the link and then dropped it for the request itself, so the
      // hostname survived (it is baked into the link) and nothing else did.
      const merged = await this.resolveScope(this.mergeScope(scope, options));
      const link = await this.getLinkByName(name, merged);
      return this.followRemote(link, config, merged);
    };

    $.can = () => {
      return this.can(name);
    };

    return $;
  }

  /**
   * Open a `$sse` over HTTP: the request {@link followRemote} would make,
   * answered by a stream of typed events. A refusal before the stream opens
   * (401, 404, 429) rejects with its typed error.
   */
  protected async followStream(
    link: HttpClientLink,
    config: Partial<ServerRequestConfigEntry> = {},
    options: ClientRequestOptions & ResolvedClientScope = {},
  ): Promise<SseFetchResponse<unknown>> {
    const { action, host, forwarded } = await this.prepareRemote(link, options);
    const response = await this.httpClient.fetchStream({
      host,
      config,
      options: forwarded,
      action: action,
    });
    return new SseFetchResponse(response);
  }

  /**
   * The action, host and request options of a call to a remote link: the
   * credential ladder, the request id, the API prefix. Shared by
   * {@link followRemote}, {@link followStream} and {@link followProxied}.
   *
   * `ambient: false` leaves out every credential this process holds (the
   * incoming request's, the default origin's, the service account's): the
   * call carries what `options` names and nothing else.
   */
  protected async prepareRemote(
    link: HttpClientLink,
    options: ClientRequestOptions & ResolvedClientScope = {},
    ambient = true,
  ): Promise<{
    action: HttpClientLink;
    host: string | undefined;
    forwarded: ClientRequestOptions & ClientScope;
  }> {
    // Weakest first, each source overwriting the one before it:
    //
    //   ALS  <  default origin credential  <  scope.headers
    //        <  scope.authorization  <  per-call headers
    //
    // and, outside any incoming request only, the link's service account
    // when none of them named an authorization.
    const headers = new Headers();

    // The ambient incoming request. Exactly right when a server proxies on
    // behalf of the user who called it, and wrong the moment this client named
    // a credential of its own: the point of a scope credential is that it is
    // not the visitor's. Weakest, so it only fills a gap; unchanged for every
    // caller that sets nothing, which is every caller that exists today.
    //
    // Read untracked, then reported only when it forwards a credential
    // (#E78): a remote call carrying the visitor's authorization returns
    // whatever the remote decides for them, which nothing here can observe,
    // so the page is personal. One without a credential is the same for
    // every visitor.
    const als = ambient
      ? this.alepha.store.getUntracked("alepha.http.request")
      : undefined;
    if (als?.headers.authorization) {
      this.alepha.store
        .recorder()
        ?.personal({ kind: "remote", key: link.name });
      headers.set("authorization", als.headers.authorization);
    }

    // A host-less link in a browser with a default origin goes there, with
    // the default credential: below the scope's own, which wins.
    const origin = link.host ? undefined : this.defaultOrigin();
    const defaultAuthorization =
      origin && ambient ? await this.resolveDefaultAuthorization() : undefined;
    if (defaultAuthorization) {
      headers.set("authorization", defaultAuthorization);
    }

    for (const [name, value] of this.scopeHeaders(options)) {
      headers.set(name, value);
    }

    for (const [name, value] of new Headers(options.request?.headers)) {
      headers.set(name, value);
    }

    // A `$remote`'s service account is this server's own identity towards
    // that remote, for a call made outside any incoming request (a job, a
    // hook, start) that nothing else gave a credential.
    //
    // ⚠️ Never inside an incoming request, whatever it carries. A request
    // without an `Authorization` header is not an anonymous one (an API key
    // in the query, a session cookie), and signing its relayed call with the
    // account would hand any caller, anonymous included, the account's
    // rights on the remote. There the call forwards what the caller has,
    // even nothing.
    const incoming = this.alepha.store.getUntracked("alepha.http.request");
    if (
      ambient &&
      !incoming &&
      link.serviceAccount &&
      !headers.has("authorization")
    ) {
      headers.set(
        "authorization",
        await this.serviceAuthorization(link.serviceAccount),
      );
    }

    const context = this.alepha.context.get("context");
    if (typeof context === "string") {
      headers.set("x-request-id", context);
    }

    const action = {
      ...link,
      serviceAccount: undefined,
      // schema is not used in the client,
      // we assume that TypeScript will check
      schema: {
        body: z.any(),
        response: z.any(),
      },
    };

    // prefix with service when host is not defined (e.g. browser)
    if (!link.host && link.service) {
      action.path = `/${link.service}${action.path}`;
    }

    action.path = `${action.prefix ?? "/api"}${action.path}`;
    action.prefix = undefined; // prefix is not used in the client

    // A fresh object rather than a mutated one. `{ ...scope, ...options }` is
    // a shallow merge, so `options.request` IS the scope's own object, and
    // writing headers onto it persists one call's ambient credential into
    // every later call made from the same client.
    //
    // ⚠️ The scope's own keys are stripped, not carried. `fetchAction` ends
    // with `fetch(url, { ...request, schema, ...options })`, so a stray
    // `headers` on `options` would clobber the ladder composed above, and
    // `authorization` may be a function, which has no business on a RequestInit.
    //
    // `delete` rather than `= undefined`: the key surviving with an undefined
    // value clobbers just as thoroughly as a real one.
    const forwarded: ClientRequestOptions & ClientScope = { ...options };
    delete forwarded.authorization;
    delete forwarded.headers;
    delete forwarded.hostname;
    delete forwarded.service;
    forwarded.request = { ...options.request, headers };

    let host = link.host ?? origin;
    if (!host) {
      // A local action called over HTTP on the server that hosts it: to its
      // own address, as `$action.fetch()` does. A relative URL is refused by
      // `fetch` outside a browser.
      const unix = this.ownServer?.unix;
      host = unix ? "http://localhost" : this.ownServer?.hostname;
      if (unix) {
        forwarded.unix ??= unix;
      }
    }

    return { action, host, forwarded };
  }

  protected async followRemote(
    link: HttpClientLink,
    config: Partial<ServerRequestConfigEntry> = {},
    options: ClientRequestOptions & ResolvedClientScope = {},
  ): Promise<FetchResponse> {
    const { action, host, forwarded } = await this.prepareRemote(link, options);

    // else, make a request
    return this.httpClient.fetchAction({
      host,
      config,
      options: forwarded,
      action: action, // schema.body ZodAny is not accepted
    });
  }

  protected async getLinkByName(
    name: string,
    options: ResolvedClientScope = {},
  ): Promise<HttpClientLink> {
    // First, and self-contained: a named host resolves against that host's own
    // registry and nothing else. Everything below is the local/browser/SSR
    // path, unchanged. The `isBrowser()` gate on the auto-fetch is dropped for
    // this branch alone, which is what lets a CLI, a worker or a script
    // resolve at all.
    if (options.hostname) {
      return await this.getRemoteLinkByName(name, options);
    }

    if (
      this.alepha.isBrowser() &&
      !this.alepha.store.getUntracked("alepha.server.request.apiLinks")
    ) {
      await this.fetchLinks();
    }

    const link = this.links.find(
      (a) =>
        a.name === name && (!options.service || options.service === a.service),
    );

    // Same reason `can()` does this: the `links` getter only calls
    // loadRegistry on the browser branch, so during SSR `restricted` would
    // otherwise stay empty and a forbidden action would report 401 on the
    // server and 403 in the browser: the page would redirect to login on
    // first paint and only then render the refusal.
    //
    // Untracked (#E78), like `links`: the action's own guards decide.
    const registry = this.alepha.store.getUntracked(
      "alepha.server.request.apiLinks",
    );
    if (registry && registry !== this.lastLoadedRegistry) {
      this.loadRegistry(registry);
    }

    if (!link) {
      // An action the server knows about but pruned for this caller is a
      // permission problem, not a missing route. Saying 401 here sends a
      // signed-in user to the login page for what is really a refusal,
      // and leaves the app unable to tell the two apart without matching
      // on the message text. `restricted` is only populated for
      // authenticated callers, so anonymous requests still get 401 and
      // still redirect to login.
      const error = this.restricted.has(name)
        ? new ActionForbiddenError({ action: name })
        : new ActionNotFoundError({ action: name });
      // mimic http error handling
      await this.alepha.events.emit("client:request:error", {
        route: link,
        error,
      });
      throw error;
    }

    // A `hostname` never reaches here any more: it is answered by the remote
    // branch above, against the remote's own registry. Stamping the host onto
    // a LOCAL link was the weaker mechanism this replaces: it borrowed this
    // container's paths, prefix and permission view and pointed them at
    // someone else's server.
    return link;
  }

  protected async getRemoteLinkByName(
    name: string,
    scope: ResolvedClientScope,
  ): Promise<HttpClientLink> {
    const registry = await this.remoteRegistry(scope);
    const link = registry.links.get(name);

    if (link?.kind === "sse") {
      // Refused by name: a client whose scope names a host is a
      // `RemoteVirtualClient`, which offers no `$sse`, and this says at call
      // time what that type says at compile time.
      //
      // Deliberately scoped to the remote-registry path: `$remote` links carry
      // no `kind`, so nothing existing can trip this.
      throw new AlephaError(
        `Action ${name} is a server-sent-events stream, and $client does not open one on a remote host (${scope.hostname}). Call it from a process that hosts the action, or reach the endpoint directly.`,
      );
    }

    if (!link) {
      // The same distinction the local path draws, drawn from the remote's own
      // answer: `restricted` is what that server said exists but is not yours
      // to call, and it is only populated for authenticated callers.
      const error = registry.restricted.has(name)
        ? new ActionForbiddenError({ action: name })
        : new ActionNotFoundError({ action: name });
      await this.alepha.events.emit("client:request:error", {
        route: link,
        error,
      });
      throw error;
    }

    return link;
  }
}

// ---------------------------------------------------------------------------------------------------------------------

export interface HttpClientLink {
  name: string;
  path: string;
  method?: string;
  kind?: string;
  contentType?: string;
  service?: string;
  secured?: boolean | SecureOptions;
  prefix?: string;
  group?: string;
  // -- server only --
  host?: string;
  /**
   * The `$remote`'s service account: the credential of a call to this link
   * that carries no authorization of its own.
   */
  serviceAccount?: ServiceAccountPrimitive;
  /**
   * The action's exceptions to the runtime rules, for the unit a batch
   * entry calling it runs in.
   */
  rules?: RuntimeRuleOverrides;
  /**
   * Whether the action is excluded from every runtime rule (`silent: true`),
   * for the unit a batch entry calling it runs in.
   */
  silent?: boolean;
  schema?: RequestConfigSchema;
  handler?: (
    request: ServerRequest,
    options: ClientRequestOptions,
  ) => Async<ServerResponseBody>;
}

export interface ClientScope {
  service?: string;
  hostname?: string;

  /**
   * Credential sent with every request this client makes, including the fetch
   * of the remote's action registry.
   *
   * A thunk as well as a string, and the thunk is awaited per request rather
   * than resolved once: a device-flow token refreshes, and a long-running
   * process that pinned the first value would work for an hour and then fail
   * for good. A plain string stays accepted because it is the common case.
   *
   * Allowed without a `hostname`, and applied wherever a request is actually
   * made, which means it is **inert when the link resolves to a local
   * handler**, since there is no request to carry it.
   */
  authorization?: string | (() => Async<string>);

  /**
   * Extra headers sent with every request, the registry fetch included.
   *
   * Below {@link authorization} in precedence, so naming both is not
   * ambiguous.
   */
  headers?: Record<string, string>;
}

/**
 * The address of the server this process runs: the same two fields as
 * `ServerProvider`, which is what gives them.
 */
export interface OwnServer {
  /**
   * Its origin, empty in serverless mode, where nothing listens.
   */
  hostname: string;

  /**
   * The Unix socket it listens on instead of a port.
   */
  unix?: string;
}

/**
 * A {@link ClientScope} whose credential thunk has been awaited.
 *
 * Resolved once at the entry point of a call and threaded down, so a thunk
 * that costs a network round-trip is not paid twice - once to key the registry
 * and once to make the request.
 */
export interface ResolvedClientScope extends Omit<
  ClientScope,
  "authorization"
> {
  authorization?: string;
}

/**
 * One remote Alepha app's action registry, as this client holds it.
 */
export interface RemoteRegistry {
  /**
   * The remote's callable actions, with its host and prefix already stamped
   * so nothing has to be recomposed at call time.
   */
  links: Map<string, HttpClientLink>;

  /**
   * What the remote said exists but is not callable by this caller. Empty for
   * an anonymous fetch, by design: see `restricted` in
   * `apiRegistryResponseSchema`.
   */
  restricted: Set<string>;

  fetchedAt: number;
}

export type HttpVirtualClient<T> = {
  [
    K in keyof T as T[K] extends ActionPrimitive<RequestConfigSchema>
      ? K
      : never
  ]: T[K] extends ActionPrimitive<infer Schema> ? VirtualAction<Schema> : never;
} & {
  [
    K in keyof T as T[K] extends SsePrimitive<SseConfigSchema> ? K : never
  ]: T[K] extends SsePrimitive<infer Schema> ? VirtualSse<Schema> : never;
};

/**
 * What a client reaches on a REMOTE app: actions, and no `$sse`.
 *
 * `$sse` is left out because `getRemoteLinkByName` refuses a stream on a
 * remote host at call time: the type says the same thing the runtime does.
 */
export type RemoteVirtualClient<T> = {
  [
    K in keyof T as T[K] extends ActionPrimitive<RequestConfigSchema>
      ? K
      : never
  ]: T[K] extends ActionPrimitive<infer Schema> ? VirtualAction<Schema> : never;
};

export interface VirtualAction<T extends RequestConfigSchema> extends Pick<
  ActionPrimitive<T>,
  "name" | "run" | "fetch"
> {
  (
    config?: ClientRequestEntry<T>,
    opts?: ClientRequestOptions,
  ): Promise<ClientRequestResponse<T>>;
  can: () => boolean;
}

export interface VirtualSse<T extends SseConfigSchema> {
  /**
   * Open the stream. `options.request.signal` ends it, in the browser as on
   * the server.
   */
  (
    config?: SseRequestEntry<T>,
    options?: ClientRequestOptions,
  ): Promise<AsyncIterable<SseEventData<T>>>;
  name: string;
  can: () => boolean;
}
