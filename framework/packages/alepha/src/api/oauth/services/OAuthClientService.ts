import { createHash } from "node:crypto";

import { $hook, $inject, $store, Alepha, AlephaError } from "alepha";
import { $cache } from "alepha/cache";
import { CryptoProvider } from "alepha/crypto";
import { DateTimeProvider } from "alepha/datetime";
import { $logger } from "alepha/logger";
import { $repository } from "alepha/orm";
import {
  type IssuerPrimitive,
  JwtProvider,
  type UserAccount,
} from "alepha/security";

import { oauthOptions } from "../atoms/oauthOptions.ts";
import {
  type OAuthClientEntity,
  oauthClientEntity,
} from "../entities/oauthClientEntity.ts";
import { OAuthClientMetadataError } from "../errors/OAuthClientMetadataError.ts";

/**
 * The user projection a realm's `loadUser` hands to the OAuth module:
 * a `UserAccount` plus the OIDC profile extras the id_token mints
 * (`email_verified`; `firstName`/`lastName` map to `given_name`/`family_name`).
 */
export interface OidcIssuerUser extends UserAccount {
  emailVerified?: boolean;
}

export interface RegisterClientOptions {
  realm: string;
  /**
   * Explicit client id (an OIDC client an application registers itself).
   * When omitted, `mcp_` and 32 hex characters are generated (Dynamic
   * Client Registration).
   */
  clientId?: string;
  clientName?: string;
  redirectUris: string[];
  scopes?: string[];
  /**
   * `confidential` clients require a `secret` (stored hashed) and authenticate
   * at the token endpoint. Defaults to `public` (PKCE only).
   */
  type?: "public" | "confidential";
  /**
   * First-party client: skip the consent screen (see the entity field).
   */
  trusted?: boolean;
  /**
   * Raw secret for a confidential client; stored as a scrypt hash.
   */
  secret?: string;
  /**
   * Who created the client. Defaults to `"admin"` when `clientId` is given,
   * since naming the id is an application configuring its own client, and to
   * `"dcr"` otherwise. Only `"dcr"` clients are purged when they stay unused.
   */
  source?: "dcr" | "user" | "admin";
  createdByUserId?: string;
  /**
   * RFC 7591 / SEP-837 `application_type`. When given, it decides the
   * redirect URIs accepted: `web` https only, `native` loopback http and
   * private-use schemes too. Absent, the general rule (https, or http to the
   * loopback) applies, which is what code-registered clients rely on.
   */
  applicationType?: "native" | "web";
}

/**
 * Core OAuth 2.1 service backing the authorization server.
 *
 * Responsibilities:
 * - Client registration (RFC 7591 Dynamic Client Registration) and lookup,
 *   with redirect_uri validation: exact, except that a registered `*`
 *   matches one host label and a loopback URI matches on any port.
 * - Stateless PKCE authorization codes: minting short-lived signed JWTs that
 *   carry the grant, and verifying/consuming them (replay, expiry, client and
 *   redirect_uri checks, S256 PKCE).
 * - Realm issuer registry: realms register an issuer + user loader so the
 *   token endpoint can mint access tokens without depending on realm wiring.
 */
export class OAuthClientService {
  protected readonly alepha = $inject(Alepha);
  protected readonly dateTime = $inject(DateTimeProvider);
  protected readonly log = $logger();
  protected readonly repo = $repository(oauthClientEntity);
  protected readonly jwt = $inject(JwtProvider);
  protected readonly crypto = $inject(CryptoProvider);
  protected readonly options = $store(oauthOptions);

  /**
   * A first-party client whose redirect this server would refuse from anybody
   * else is a mistake in the options: said at boot, not at a user's sign-in.
   */
  protected readonly checkFirstPartyClients = $hook({
    on: "start",
    handler: () => {
      for (const client of this.options.firstPartyClients ?? []) {
        for (const uri of client.redirectUris) {
          this.assertValidRedirectUri(uri, "native");
        }
      }
    },
  });

  /**
   * Authorization codes already redeemed, one counter per code `jti`: the
   * redemption that takes the counter from 0 to 1 spends the code, any
   * other finds it spent.
   *
   * In the cache, so single use holds wherever the instances share one
   * (Redis, the database cache, which is the default on Workers with a
   * database). With the in-memory default it holds per process, and with
   * Cloudflare KV the counter is not atomic: there a code can be redeemed
   * once per instance during its 60 s, by a caller that also holds the
   * PKCE verifier. An entry outlives the code it guards and then ends.
   */
  protected readonly usedCodes = $cache<number>({
    name: "oauth-code-used",
    ttl: [120, "seconds"],
  });

  /**
   * Stand-in label substituted for the `*` of a registered redirect_uri so the
   * pattern can be parsed by `new URL()` like any other. Must be a valid
   * single hostname label; see `redirectUriMatches`.
   */
  protected readonly wildcardLabel = "alepha-wildcard-label";

  /**
   * Registry of realm issuers used to mint access tokens. Populated by
   * `$realm` (via `registerIssuer`) so the OAuth module does not depend on the
   * realm wiring directly.
   */
  protected readonly issuers = new Map<
    string,
    {
      issuer: IssuerPrimitive;
      loadUser: (userId: string) => Promise<OidcIssuerUser>;
    }
  >();

  /**
   * Answers which of the given client ids still have a session.
   *
   * ⚠️ **Registered by `$realm`, exactly like {@link registerIssuer}, and
   * for the same reason.** `sessions` is `api/users`' table, `api/users`
   * already depends on this module, and the reverse edge is a crash rather
   * than a lint warning. So the dependency runs the way it already runs and
   * this module is handed a function.
   *
   * Absent, {@link clientIdsWithSessions} answers "all of them", so the
   * prune job deletes nothing. That is the right default for a probe whose
   * absence means "cannot tell": the failure of a cleanup is leaving rows,
   * never removing a client somebody is using.
   */
  protected sessionProbe?: (clientIds: string[]) => Promise<Set<string>>;

  public registerSessionProbe(
    probe: (clientIds: string[]) => Promise<Set<string>>,
  ): void {
    this.sessionProbe = probe;
  }

  /**
   * Of the given client ids, those a session still references.
   *
   * ⚠️ With no probe registered this returns every id it was given, so a
   * caller pruning "the ones nobody uses" prunes nothing. Fail closed: this
   * answer decides deletions.
   */
  public async clientIdsWithSessions(
    clientIds: string[],
  ): Promise<Set<string>> {
    if (!this.sessionProbe) {
      return new Set(clientIds);
    }
    return this.sessionProbe(clientIds);
  }

  /**
   * Register a realm issuer and a user loader. Called by `$realm` so the
   * OAuth token endpoint can mint access tokens for that realm.
   */
  public registerIssuer(
    realm: string,
    issuer: IssuerPrimitive,
    loadUser: (userId: string) => Promise<OidcIssuerUser>,
  ): void {
    this.issuers.set(realm, { issuer, loadUser });
  }

  /**
   * Mint an access token for a consumed authorization-code grant, using the
   * issuer registered for `realm`. Throws if the realm has no issuer.
   */
  public async issueAccessToken(
    realm: string,
    grant: {
      userId: string;
      scopes: string[];
      resource?: string;
      clientId?: string;
    },
  ): Promise<{
    access_token: string;
    expires_in?: number;
    refresh_token?: string;
  }> {
    const entry = this.issuers.get(realm);
    if (!entry) {
      throw new AlephaError(`No issuer registered for realm '${realm}'`);
    }
    const user = await entry.loadUser(grant.userId);
    // Tag the session the issuer creates with the OAuth client, so it can
    // later be surfaced as a "connected app" and revoked individually, and
    // with the grant's scopes, which the issuer resolves into what the token
    // may do (and resolves again on every refresh, from the session row).
    // And with the resource the grant is bound to (RFC 8707), which becomes
    // the token's audience beside the realm and survives every refresh.
    const tokens = await entry.issuer.createToken(user, undefined, {
      clientId: grant.clientId,
      scopes: grant.scopes,
      resource: grant.resource,
    });
    return {
      access_token: tokens.access_token,
      expires_in: tokens.expires_in,
      refresh_token: tokens.refresh_token,
    };
  }

  /**
   * Open an ordinary session for a first-party client's consumed grant: no
   * client, no scope and no resource on it, so it refreshes, reads and signs
   * out as one opened on the website does.
   */
  public async issueSession(
    realm: string,
    userId: string,
  ): Promise<{
    access_token: string;
    expires_in?: number;
    refresh_token?: string;
    refresh_token_expires_in?: number;
  }> {
    const entry = this.issuers.get(realm);
    if (!entry) {
      throw new AlephaError(`No issuer registered for realm '${realm}'`);
    }
    const tokens = await entry.issuer.createToken(await entry.loadUser(userId));
    return {
      access_token: tokens.access_token,
      expires_in: tokens.expires_in,
      refresh_token: tokens.refresh_token,
      refresh_token_expires_in: tokens.refresh_token_expires_in,
    };
  }

  /**
   * Mint an OIDC `id_token` for a consumed grant, signed by the realm's issuer
   * key (asymmetric when configured). Claims: iss, sub, aud (client_id), exp,
   * iat, nonce (when present), plus the standard profile claims the loader
   * provides: email, email_verified, name, given_name, family_name,
   * preferred_username, picture.
   */
  public async issueIdToken(
    realm: string,
    params: {
      userId: string;
      clientId: string;
      issuer: string;
      nonce?: string;
    },
  ): Promise<string> {
    const entry = this.issuers.get(realm);
    if (!entry) {
      throw new AlephaError(`No issuer registered for realm '${realm}'`);
    }
    const user = await entry.loadUser(params.userId);
    const iat = this.dateTime.now().unix();
    const exp = iat + entry.issuer.accessTokenExpiration.asSeconds();
    return this.jwt.create(
      {
        iss: params.issuer,
        sub: user.id,
        aud: params.clientId,
        exp,
        iat,
        ...(params.nonce ? { nonce: params.nonce } : {}),
        ...(user.email ? { email: user.email } : {}),
        ...(user.emailVerified !== undefined
          ? { email_verified: user.emailVerified }
          : {}),
        ...(user.name ? { name: user.name } : {}),
        ...(user.firstName ? { given_name: user.firstName } : {}),
        ...(user.lastName ? { family_name: user.lastName } : {}),
        ...(user.username ? { preferred_username: user.username } : {}),
        ...(user.picture ? { picture: user.picture } : {}),
      },
      realm,
      { header: { typ: "JWT" } },
    );
  }

  /**
   * Exchange a refresh token for a fresh access token (OAuth 2.1
   * `refresh_token` grant), using the issuer registered for `realm`. Lets an
   * MCP client stay connected for the refresh token's full lifetime without
   * re-running the authorization flow. Throws if the realm has no issuer or
   * the refresh token is invalid/expired.
   */
  public async refreshAccessToken(
    realm: string,
    refreshToken: string,
  ): Promise<{
    access_token: string;
    expires_in?: number;
    refresh_token?: string;
    /**
     * Subject of the refreshed session: it lets the token endpoint re-mint an
     * OIDC `id_token` for relying parties that forward it as the Bearer.
     */
    userId: string;
    /**
     * OAuth client the refreshed session was minted for, so the token endpoint
     * can refuse a client refreshing someone else's session.
     */
    clientId?: string;
    /**
     * The scopes the session's grant was given, so the token endpoint answers
     * a refresh with an `id_token` only when they hold `openid`. Undefined for
     * a session that recorded none.
     */
    scopes?: string[];
  }> {
    const entry = this.issuers.get(realm);
    if (!entry) {
      throw new AlephaError(`No issuer registered for realm '${realm}'`);
    }
    const { tokens, user, clientId, scopes } =
      await entry.issuer.refreshToken(refreshToken);
    return {
      access_token: tokens.access_token,
      expires_in: tokens.expires_in,
      refresh_token: tokens.refresh_token,
      userId: user.id,
      clientId,
      scopes,
    };
  }

  /**
   * Register a new OAuth client. Used by the RFC 7591 DCR endpoint and,
   * later, by user/admin UIs (via the `source` field).
   */
  public async register(
    options: RegisterClientOptions,
  ): Promise<OAuthClientEntity> {
    if (options.redirectUris.length === 0) {
      throw new OAuthClientMetadataError(
        { reason: "invalid_redirect_uri" },
        { message: "At least one redirect_uri is required" },
      );
    }
    for (const uri of options.redirectUris) {
      this.assertValidRedirectUri(uri, options.applicationType);
    }

    const type = options.type ?? "public";
    if (type === "confidential" && !options.secret) {
      throw new OAuthClientMetadataError(
        { reason: "invalid_client_metadata" },
        { message: "A confidential client requires a secret" },
      );
    }

    const reusable = await this.findReusableClient(options, type);
    if (reusable) {
      // Deliberately a DIFFERENT line from "OAuth client registered", so
      // the production logs show the dedupe working rather than looking
      // like a registration that never happened.
      this.log.info("OAuth client reused", {
        clientId: reusable.clientId,
        clientName: reusable.clientName,
      });
      return reusable;
    }

    const clientId =
      options.clientId ?? `mcp_${this.crypto.randomUUID().replace(/-/g, "")}`;
    const clientSecretHash = options.secret
      ? await this.crypto.hashPassword(options.secret)
      : undefined;

    const client = await this.repo.create({
      clientId,
      clientName: options.clientName || "OAuth Client",
      redirectUris: options.redirectUris,
      scopes: options.scopes ?? ["openid"],
      realm: options.realm,
      type,
      trusted: options.trusted ?? false,
      clientSecretHash,
      source: options.source ?? (options.clientId ? "admin" : "dcr"),
      createdByUserId: options.createdByUserId,
      applicationType: options.applicationType,
    });

    this.log.info("OAuth client registered", {
      clientId,
      type,
      source: client.source,
    });
    return client;
  }

  /**
   * Stamp a client as used, on every successful token grant.
   *
   * ⚠️ **The column existed and nothing wrote it**: all 44 production rows
   * held NULL, so "registered, used once, then abandoned" was
   * indistinguishable from "registered and never used". Writing it is what
   * lets that distinction exist at all, and it costs one UPDATE per
   * fifteen-minute refresh.
   *
   * Best effort by design: a token has already been minted by the time this
   * runs, and failing the grant because a bookkeeping write failed would
   * turn a cosmetic problem into an outage.
   */
  public async markClientUsed(clientId: string): Promise<void> {
    if (!clientId) {
      return;
    }
    try {
      const client = await this.findRegistered(clientId);
      if (!client) {
        return;
      }
      await this.repo.updateById(client.id, {
        lastUsedAt: this.dateTime.nowISOString(),
      });
    } catch (error) {
      this.log.warn("Could not stamp OAuth client as used", {
        clientId,
        error,
      });
    }
  }

  /**
   * An already-registered client this registration may be handed back
   * instead of minting a new one.
   *
   * ## Why this exists
   *
   * claude.ai never reuses its client registration: every connect runs
   * RFC 7591 Dynamic Client Registration, and this method used to insert
   * unconditionally. Production accumulated **39 rows named "Claude", of
   * which 7 ever got a session** - and, worse, one account's Connected apps
   * page listed four live-looking "Claude" entries, because four sessions
   * carried four different `client_id`s and nothing could tell they were the
   * same application.
   *
   * Reuse is what lets the connections list group by client at all.
   *
   * ## ⚠️ Every guard below is load-bearing
   *
   * - **`options.clientId` given** means somebody registered a specific
   *   client on purpose (an application's OIDC seeder). Never dedupe those: the
   *   id is the contract.
   * - **Confidential clients never dedupe.** The caller would receive a
   *   `client_id` whose secret it does not hold, and every token request
   *   would then 401.
   * - **A revoked client is never resurrected.** Revocation is a deliberate
   *   act; handing the same id back defeats it.
   * - **Realm** scopes every other read in this service, and a client is a
   *   row in one realm.
   * - **`redirectUris` compare as a SET**, not as an ordered list: two
   *   registrations naming the same URIs in a different order are the same
   *   client, and one naming a URI the other does not is not.
   * - **`scopes` compare as a set too, and `applicationType` exactly.** The
   *   client handed back is the one the caller will authorize as: with other
   *   scopes it would be refused the ones it registered for, or granted more
   *   than it asked, and `applicationType` decides which redirects it may
   *   use.
   *
   * Sharing one `client_id` between two installs of the same public client
   * is safe, and is the same reasoning that lets `token_endpoint_auth_method:
   * "none"` work at all: for a public client the id is not a secret, PKCE
   * binds the code to the verifier, and the redirect_uri is matched exactly.
   *
   * ⚠️ **No index for this, on purpose.** The table holds tens of rows and
   * DCR is rate limited to ten per IP per fifteen minutes, so the scan is
   * cheaper than the migration an index would need. Measure before
   * disagreeing.
   */
  protected async findReusableClient(
    options: RegisterClientOptions,
    type: "public" | "confidential",
  ): Promise<OAuthClientEntity | undefined> {
    if (options.clientId || type !== "public" || options.secret) {
      return undefined;
    }
    const source = options.source ?? "dcr";
    if (source !== "dcr") {
      return undefined;
    }

    const candidates = await this.repo.findMany({
      where: {
        realm: { eq: options.realm },
        clientName: { eq: options.clientName || "OAuth Client" },
        source: { eq: "dcr" },
        type: { eq: "public" },
      },
    });

    // The set comparison happens here rather than in the query:
    // `FilterOperators` has no set equality, and the column is JSON on both
    // sqlite and postgres.
    const wanted = this.redirectUriKey(options.redirectUris);
    const scopes = this.redirectUriKey(options.scopes ?? ["openid"]);
    return candidates.find(
      (candidate) =>
        !candidate.revokedAt &&
        !candidate.clientSecretHash &&
        this.redirectUriKey(candidate.redirectUris) === wanted &&
        this.redirectUriKey(candidate.scopes) === scopes &&
        (candidate.applicationType ?? undefined) === options.applicationType,
    );
  }

  /**
   * Order-insensitive, duplicate-insensitive identity of a list of
   * redirect_uris or of scopes, so two registrations naming the same set
   * match however they spelled the order.
   */
  protected redirectUriKey(uris: string[]): string {
    return [...new Set(uris)].sort().join("\n");
  }

  /**
   * Idempotently align a registered client's redirect_uri allowlist with the
   * given list. No-op when the client is unknown or the list already matches:
   * safe to call from post-deploy seeders (allowlist changes ship as code, and
   * `register` alone would leave existing rows stale).
   */
  public async updateRedirectUris(
    clientId: string,
    redirectUris: string[],
  ): Promise<void> {
    if (redirectUris.length === 0) {
      throw new OAuthClientMetadataError(
        { reason: "invalid_redirect_uri" },
        { message: "At least one redirect_uri is required" },
      );
    }
    for (const uri of redirectUris) {
      this.assertValidRedirectUri(uri);
    }
    const client = await this.findRegistered(clientId);
    if (!client) {
      return;
    }
    if (
      client.redirectUris.length === redirectUris.length &&
      client.redirectUris.every((uri, i) => uri === redirectUris[i])
    ) {
      return;
    }
    await this.repo.updateById(client.id, { redirectUris });
    this.log.info("OAuth client redirect_uris updated", {
      clientId,
      redirectUris,
    });
  }

  /**
   * Verify a confidential client's secret against its stored scrypt hash.
   * Returns false for unknown/revoked/public (no-hash) clients.
   */
  public async verifySecret(
    clientId: string,
    secret: string,
  ): Promise<boolean> {
    const client = await this.findByClientId(clientId);
    if (!client || client.revokedAt || !client.clientSecretHash) {
      return false;
    }
    return this.crypto.verifyPassword(secret, client.clientSecretHash);
  }

  /**
   * Validate a registered redirect_uri: https, or http to the loopback
   * interface, and at most a single `*`, which must live inside the host
   * (see `redirectUriMatches` for the matching rule).
   *
   * ## The loopback, and only the loopback, may be plain http
   *
   * RFC 8252 §7.3 has a native app (a CLI, a desktop MCP client) listen on
   * the loopback interface and register `http://127.0.0.1:{port}/...` or
   * `http://[::1]:{port}/...`; §8.3 calls `localhost` NOT RECOMMENDED, and
   * it is accepted too because clients use it anyway. The code never leaves
   * the machine, which is what makes the missing TLS acceptable.
   *
   * ⚠️ The host is compared on the PARSED URL. This used to be
   * `startsWith("http://localhost")`, which refused the recommended
   * `127.0.0.1` form outright and accepted `http://localhost.example.com`
   * and `http://localhostevil.com`: a cleartext redirect to somebody else's
   * host.
   *
   * @throws {OAuthClientMetadataError} `invalid_redirect_uri`, which the DCR
   * route answers with a 400.
   */
  protected assertValidRedirectUri(
    uri: string,
    applicationType?: "native" | "web",
  ): void {
    const refuse = (reason: string) =>
      new OAuthClientMetadataError(
        { reason: "invalid_redirect_uri" },
        { message: `${reason}: ${uri}` },
      );

    // A native app may also come back through a private-use scheme
    // (RFC 8252 §7.1), where no host exists to check and the exact match at
    // authorize is the rule.
    if (applicationType === "native" && this.isPrivateUseScheme(uri)) {
      if (uri.includes("*")) {
        throw refuse("A wildcard is not allowed in a private-use redirect_uri");
      }
      return;
    }

    const stars = (uri.match(/\*/g) ?? []).length;
    if (stars > 1) {
      throw refuse("At most one '*' wildcard is allowed in redirect_uri");
    }
    let parsed: URL;
    try {
      parsed = new URL(uri.replace("*", this.wildcardLabel));
    } catch {
      throw refuse("Invalid redirect_uri");
    }
    const secure = parsed.protocol === "https:";
    const loopback =
      parsed.protocol === "http:" && this.isLoopbackHost(parsed.hostname);
    if (!secure && !loopback) {
      throw refuse("Invalid redirect_uri");
    }
    // A web client is a server somewhere: its redirect is https, never the
    // loopback of whatever machine the browser runs on.
    if (applicationType === "web" && !secure) {
      throw refuse("A web client's redirect_uri must be https");
    }
    if (stars === 1) {
      const host = uri.slice(uri.indexOf("://") + 3).split("/")[0] ?? "";
      if (
        !host.includes("*") ||
        !parsed.hostname.includes(this.wildcardLabel)
      ) {
        throw refuse("Wildcard '*' is only allowed in the host");
      }
    }
  }

  /**
   * Whether a redirect URI uses a private-use URI scheme (RFC 8252 §7.1),
   * like `com.example.app:/cb` or `github-app://oauth/callback`.
   *
   * The RFC only RECOMMENDS a reverse domain name: a dot-less scheme is
   * accepted, since real clients publish one (GitHub Copilot's document
   * lists `github-app://`). Refused are http(s), which the general rule
   * covers, and {@link nonPrivateUseSchemes}.
   */
  protected isPrivateUseScheme(uri: string): boolean {
    const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(uri)?.[1]?.toLowerCase();
    return (
      !!scheme &&
      scheme !== "http" &&
      scheme !== "https" &&
      !this.nonPrivateUseSchemes.includes(scheme)
    );
  }

  /**
   * Schemes a redirect may never use as a private-use scheme: they run
   * script, read local or browser state, or name a network transport rather
   * than an app.
   */
  protected nonPrivateUseSchemes = [
    "javascript",
    "vbscript",
    "data",
    "file",
    "blob",
    "about",
    "filesystem",
    "view-source",
    "ws",
    "wss",
    "ftp",
    "mailto",
    "tel",
    "sms",
  ];

  // -------------------------------------------------------------------------------------------------------------------
  // Client ID Metadata Documents (MCP 2026-07-28)
  // -------------------------------------------------------------------------------------------------------------------

  /**
   * Whether a `client_id` names a Client ID Metadata Document: an https URL
   * with a path.
   */
  public isMetadataDocumentClientId(clientId: string): boolean {
    try {
      const url = new URL(clientId);
      return url.protocol === "https:" && url.pathname.length > 1;
    } catch {
      return false;
    }
  }

  /**
   * The client a request names, registering it from its Client ID Metadata
   * Document when its `client_id` is a document URL (MCP 2026-07-28: the
   * order is pre-registration, then CIMD, then DCR).
   *
   * - A row that exists and is not a CIMD row wins: pre-registration first.
   * - A CIMD row whose document is still fresh (`metadataExpiresAt`) is used
   *   as is: the row is the cache.
   * - Otherwise the document is fetched, validated and upserted as a public
   *   `source: "cimd"` row. A failed refetch falls back to the stored row for
   *   at most 24 h past its expiry; past that, or with no row, the client is
   *   unknown (`null`).
   */
  public async resolveClient(
    clientId: string,
    options: {
      realm: string;
      /**
       * `oauthOptions.clientIdMetadataDocuments`; `false` makes a URL client
       * id an ordinary lookup.
       */
      enabled: boolean;
      /**
       * Scopes a document that names none is registered with. Empty when
       * the application has no default: such a document is refused.
       */
      defaultScopes: string[];
      /**
       * Narrows the scopes a document asks for to those the application
       * declares, as registration does for DCR.
       */
      acceptScopes?: (scopes: string[]) => string[];
    },
  ): Promise<OAuthClientEntity | null> {
    const row = await this.findByClientId(clientId);
    if (!options.enabled || !this.isMetadataDocumentClientId(clientId)) {
      return row;
    }
    if (row && row.source !== "cimd") {
      return row;
    }
    const now = this.dateTime.nowMillis();
    const expiresAt = row?.metadataExpiresAt
      ? new Date(row.metadataExpiresAt).getTime()
      : 0;
    if (row && expiresAt > now) {
      return row;
    }

    try {
      const { document, maxAgeSeconds } =
        await this.fetchMetadataDocument(clientId);
      const metadata = this.parseMetadataDocument(clientId, document);
      const scopes = metadata.scopes?.length
        ? (options.acceptScopes?.(metadata.scopes) ?? metadata.scopes)
        : options.defaultScopes;
      if (scopes.length === 0) {
        // Registered with none, the client could be granted nothing and
        // would not be told why.
        throw new AlephaError(
          "Client metadata document names no scope this server declares",
        );
      }
      const values = {
        clientName: metadata.clientName,
        redirectUris: metadata.redirectUris,
        applicationType: metadata.applicationType,
        scopes,
        metadataExpiresAt: new Date(now + maxAgeSeconds * 1000).toISOString(),
      };
      if (row) {
        return await this.repo.updateById(row.id, values);
      }
      const created = await this.repo.create({
        clientId,
        realm: options.realm,
        type: "public",
        trusted: false,
        source: "cimd",
        ...values,
      });
      this.log.info("OAuth client registered from its metadata document", {
        clientId,
      });
      return created;
    } catch (error) {
      const graceUntil = expiresAt + 24 * 60 * 60 * 1000;
      if (row && now < graceUntil) {
        this.log.warn(
          "OAuth client metadata document refetch failed; serving the stored copy",
          { clientId, error },
        );
        return row;
      }
      this.log.warn("OAuth client metadata document refused", {
        clientId,
        error,
      });
      return null;
    }
  }

  /**
   * Fetch a Client ID Metadata Document, guarded for a server that must
   * fetch a URL any stranger hands it.
   *
   * Portable to workerd, where no DNS resolution is available: https only,
   * the default port only, no credentials, and a host
   * {@link isPrivateHost} does not refuse. No redirect is followed
   * (`redirect: "manual"`, any 3xx fails), the fetch times out after 5 s,
   * the body is capped at 5 KiB and must be JSON. Returns the document and
   * its freshness: the response's `max-age`, clamped to [5 min, 24 h].
   *
   * ⚠️ The guard reads the name, never the address it resolves to: a public
   * name whose DNS answers a private address passes. Keeping such a fetch
   * away from an internal network is the deployment's egress policy.
   *
   * The request itself is {@link requestMetadataDocument}.
   */
  protected async fetchMetadataDocument(
    clientId: string,
  ): Promise<{ document: unknown; maxAgeSeconds: number }> {
    const url = new URL(clientId);
    if (
      url.protocol !== "https:" ||
      url.port !== "" ||
      url.username !== "" ||
      url.password !== "" ||
      this.isPrivateHost(url.hostname)
    ) {
      throw new AlephaError(
        `Refusing to fetch client metadata from ${url.hostname}`,
      );
    }

    const response = await this.requestMetadataDocument(url);
    if (response.status !== 200) {
      throw new AlephaError(
        `Client metadata document answered ${response.status}`,
      );
    }
    const contentType = response.headers.get("content-type") ?? "";
    if (!/^application\/([a-z0-9.+-]+\+)?json\b/i.test(contentType)) {
      throw new AlephaError("Client metadata document is not JSON");
    }
    const text = await this.readCapped(response, 5 * 1024);
    return {
      document: JSON.parse(text),
      maxAgeSeconds: this.metadataMaxAge(response.headers.get("cache-control")),
    };
  }

  /**
   * Whether a URL's host may name something private, read the way a
   * resolver reads it rather than as text.
   *
   * `hostname` comes from `new URL()`, which already writes an IPv4 address
   * given in decimal, hex or octal, with or without a trailing dot, as a
   * dotted quad, and brackets an IPv6 one (IPv4-mapped included). What is
   * left to normalize is the name: case, and the trailing dot of a fully
   * qualified name, which a resolver ignores (`localhost.` is `localhost`).
   *
   * Refused: any IP literal, a name of one label, a name with an empty
   * label, `localhost`, and anything under `.localhost`, `.local` or
   * `.internal`.
   */
  protected isPrivateHost(hostname: string): boolean {
    const host = hostname.toLowerCase().replace(/\.$/, "");
    const labels = host.split(".");
    return (
      host.startsWith("[") ||
      /^\d+\.\d+\.\d+\.\d+$/.test(host) ||
      labels.length < 2 ||
      labels.some((label) => label === "") ||
      ["localhost", "local", "internal"].includes(labels[labels.length - 1])
    );
  }

  /**
   * The network half of {@link fetchMetadataDocument}, after the guard: no
   * redirect followed, 5 s timeout. A spec substitutes this.
   */
  protected requestMetadataDocument(url: URL): Promise<Response> {
    return fetch(url, {
      redirect: "manual",
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(5_000),
    });
  }

  /**
   * A response body as text, refused past `limit` bytes without reading
   * further.
   */
  protected async readCapped(
    response: Response,
    limit: number,
  ): Promise<string> {
    const declared = Number(response.headers.get("content-length"));
    if (Number.isFinite(declared) && declared > limit) {
      throw new AlephaError("Client metadata document is too large");
    }
    if (!response.body) {
      return "";
    }
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) {
        await reader.cancel();
        throw new AlephaError("Client metadata document is too large");
      }
      chunks.push(value);
    }
    const body = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) {
      body.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return new TextDecoder().decode(body);
  }

  /**
   * Seconds a document stays fresh: `max-age` clamped to [300, 86400], the
   * floor when the response names none.
   */
  protected metadataMaxAge(cacheControl: string | null): number {
    const match = /(?:^|,)\s*max-age\s*=\s*(\d+)/i.exec(cacheControl ?? "");
    const value = match ? Number(match[1]) : 0;
    return Math.min(86_400, Math.max(300, value));
  }

  /**
   * Validate a fetched document: `client_id` equal to the URL it came from,
   * a `client_name`, and `redirect_uris` that pass the same checks a
   * registration does, under the document's `application_type`. A public
   * client: a `token_endpoint_auth_method` other than `none` is refused.
   */
  protected parseMetadataDocument(
    clientId: string,
    document: unknown,
  ): {
    clientName: string;
    redirectUris: string[];
    applicationType?: "native" | "web";
    scopes?: string[];
  } {
    const refuse = (message: string) =>
      new OAuthClientMetadataError(
        { reason: "invalid_client_metadata" },
        { message },
      );
    if (!document || typeof document !== "object" || Array.isArray(document)) {
      throw refuse("Client metadata document is not an object");
    }
    const doc = document as Record<string, unknown>;
    if (doc.client_id !== clientId) {
      throw refuse("client_id does not equal the document URL");
    }
    if (typeof doc.client_name !== "string" || !doc.client_name.trim()) {
      throw refuse("client_name is required");
    }
    const uris = doc.redirect_uris;
    if (
      !Array.isArray(uris) ||
      uris.length === 0 ||
      !uris.every((it) => typeof it === "string")
    ) {
      throw refuse("redirect_uris is required");
    }
    if (
      doc.token_endpoint_auth_method !== undefined &&
      doc.token_endpoint_auth_method !== "none"
    ) {
      throw refuse("A metadata document client must be public");
    }
    // An absent `application_type` keeps the general rule (https, or http to
    // the loopback), as registration does: Claude Code's own document names
    // none and lists `http://localhost/callback`, so a `web` default would
    // refuse the very client the feature exists for.
    const applicationType =
      doc.application_type === "native" || doc.application_type === "web"
        ? doc.application_type
        : undefined;
    for (const uri of uris as string[]) {
      if (uri.includes("*")) {
        throw refuse("A metadata document may not register a wildcard");
      }
      this.assertValidRedirectUri(uri, applicationType);
    }
    const scopes =
      typeof doc.scope === "string"
        ? doc.scope.split(" ").filter(Boolean)
        : undefined;
    return {
      clientName: doc.client_name.trim().slice(0, 200),
      redirectUris: uris as string[],
      applicationType,
      scopes: scopes && scopes.length > 0 ? scopes : undefined,
    };
  }

  /**
   * Whether a parsed URL's `hostname` names the loopback interface:
   * `localhost`, `127.0.0.1` or `[::1]` (WHATWG keeps the brackets on an
   * IPv6 hostname).
   */
  protected isLoopbackHost(hostname: string): boolean {
    return (
      hostname === "localhost" ||
      hostname === "127.0.0.1" ||
      hostname === "[::1]"
    );
  }

  /**
   * Whether the application declared this client as its own, in
   * `oauthOptions.firstPartyClients`.
   */
  public isFirstParty(clientId: string): boolean {
    return this.firstPartyClient(clientId) !== undefined;
  }

  /**
   * Look up a client by its public `clientId`. Returns null if unknown. One
   * the application declares wins over any row of the same id.
   */
  public async findByClientId(
    clientId: string,
  ): Promise<OAuthClientEntity | null> {
    return (
      this.firstPartyClient(clientId) ?? (await this.findRegistered(clientId))
    );
  }

  /**
   * A first-party client in the shape of a registered one. It holds no scope:
   * its grant is the user's own session, which nothing narrows.
   */
  protected firstPartyClient(clientId: string): OAuthClientEntity | undefined {
    const declared = this.options.firstPartyClients?.find(
      (client) => client.clientId === clientId,
    );
    if (!declared) {
      return undefined;
    }
    const now = this.dateTime.nowISOString();
    return {
      id: "00000000-0000-0000-0000-000000000000",
      createdAt: now,
      updatedAt: now,
      clientId: declared.clientId,
      clientName: declared.clientName,
      redirectUris: declared.redirectUris,
      scopes: [],
      realm: this.options.realm,
      type: "public",
      trusted: false,
      source: "options",
      applicationType: "native",
    };
  }

  /**
   * The row of a registered client, never a declared one.
   */
  protected async findRegistered(
    clientId: string,
  ): Promise<OAuthClientEntity | null> {
    return (
      (await this.repo.findOne({ where: { clientId: { eq: clientId } } })) ??
      null
    );
  }

  /**
   * Narrow the scopes a client asks for to those it is actually registered
   * for. The requested scope string is attacker-controlled, so it must never
   * be trusted verbatim: a client registered for `["mcp"]` that asks for
   * `mcp admin` must only be granted `mcp`. When nothing (usable) is
   * requested, the client's full registered set is the default grant.
   * Requested order is preserved and duplicates are dropped.
   */
  public intersectScopes(
    requested: string[] | undefined,
    allowed: string[],
  ): string[] {
    if (!requested || requested.length === 0) {
      return allowed;
    }
    const allowedSet = new Set(allowed);
    const granted: string[] = [];
    for (const scope of requested) {
      if (allowedSet.has(scope) && !granted.includes(scope)) {
        granted.push(scope);
      }
    }
    return granted;
  }

  /**
   * Redirect_uri check. A registered pattern is matched byte-exact unless it
   * contains a single `*`, which matches exactly ONE host label (no dots).
   * E.g. `https://*.example.app/auth/callback` matches
   * `https://east.example.app/auth/callback` but NOT `https://example.app/...`
   * nor `https://a.b.example.app/...`.
   */
  public isRedirectUriAllowed(
    client: OAuthClientEntity,
    redirectUri: string,
  ): boolean {
    return client.redirectUris.some((pattern) =>
      this.redirectUriMatches(pattern, redirectUri),
    );
  }

  protected redirectUriMatches(pattern: string, candidate: string): boolean {
    if (!pattern.includes("*")) {
      return (
        pattern === candidate || this.loopbackMatchesAnyPort(pattern, candidate)
      );
    }
    // Never match the raw strings. `/`, `?`, `#` and `\` all terminate the
    // authority in WHATWG URL parsing, so any character class applied to the
    // pattern text can be escaped out of the host:
    // `https://evil?.example.app/cb` has host `evil`, yet a dot-free class
    // accepts it. Compare parsed URLs instead, and let the wildcard stand for one hostname label, nothing else.
    let expected: URL;
    let actual: URL;
    try {
      expected = new URL(pattern.replace("*", this.wildcardLabel));
      actual = new URL(candidate);
    } catch {
      return false;
    }

    if (
      expected.protocol !== actual.protocol ||
      expected.port !== actual.port ||
      expected.pathname !== actual.pathname ||
      expected.search !== actual.search ||
      expected.hash !== actual.hash
    ) {
      return false;
    }

    const expectedLabels = expected.hostname.split(".");
    const actualLabels = actual.hostname.split(".");
    if (expectedLabels.length !== actualLabels.length) {
      return false;
    }
    return expectedLabels.every((label, i) => {
      const candidateLabel = actualLabels[i] ?? "";
      return label === this.wildcardLabel
        ? /^[a-z0-9-]+$/.test(candidateLabel)
        : label === candidateLabel;
    });
  }

  /**
   * Whether `candidate` is the loopback redirect `pattern` on another port.
   *
   * RFC 8252 §7.3: the authorization server MUST allow any port at request
   * time for a loopback redirect, since a native app takes whichever port
   * the OS hands it on each run. A client that registered once and reuses
   * its id would otherwise work exactly once.
   *
   * Everything but the port still matches exactly: scheme, host, path,
   * query and fragment. Only a plain-http loopback pattern qualifies, so no
   * https redirect and no remote host ever gains a free port. PKCE is what
   * binds the code to the process that asked for it, which is what makes an
   * unpinned port safe on a host nobody else can reach.
   */
  protected loopbackMatchesAnyPort(
    pattern: string,
    candidate: string,
  ): boolean {
    let expected: URL;
    let actual: URL;
    try {
      expected = new URL(pattern);
      actual = new URL(candidate);
    } catch {
      return false;
    }
    return (
      expected.protocol === "http:" &&
      this.isLoopbackHost(expected.hostname) &&
      actual.protocol === expected.protocol &&
      actual.hostname === expected.hostname &&
      actual.pathname === expected.pathname &&
      actual.search === expected.search &&
      actual.hash === expected.hash &&
      actual.username === "" &&
      actual.password === ""
    );
  }

  /**
   * Mint a stateless authorization code: a short-lived signed JWT
   * (`typ: "oauth_code"`) carrying the grant. No server-side code storage.
   */
  public async createAuthorizationCode(
    realm: string,
    grant: {
      userId: string;
      clientId: string;
      redirectUri: string;
      codeChallenge: string;
      scopes: string[];
      resource?: string;
      nonce?: string;
    },
  ): Promise<string> {
    const iat = this.dateTime.now().unix();
    return this.jwt.create(
      {
        sub: grant.userId,
        client_id: grant.clientId,
        redirect_uri: grant.redirectUri,
        code_challenge: grant.codeChallenge,
        scopes: grant.scopes,
        resource: grant.resource,
        nonce: grant.nonce,
        iat,
        exp: iat + 60,
        jti: this.crypto.randomUUID(),
      },
      realm,
      { header: { typ: "oauth_code" } },
    );
  }

  /**
   * Verify and consume an authorization code. Throws on expiry, replay,
   * client/redirect mismatch, or PKCE failure. Where single use holds is
   * said on {@link usedCodes}.
   */
  public async consumeAuthorizationCode(
    realm: string,
    code: string,
    check: { clientId: string; redirectUri: string; codeVerifier: string },
  ): Promise<{
    userId: string;
    scopes: string[];
    resource?: string;
    nonce?: string;
  }> {
    const { result } = await this.jwt.parse(code, realm, {
      typ: "oauth_code",
    });
    const payload = result.payload as Record<string, unknown>;

    const jti = payload.jti as string;
    if (payload.client_id !== check.clientId) {
      throw new AlephaError("client_id mismatch");
    }
    if (payload.redirect_uri !== check.redirectUri) {
      throw new AlephaError("redirect_uri mismatch");
    }

    const computed = createHash("sha256")
      .update(check.codeVerifier)
      .digest("base64url");
    if (computed !== payload.code_challenge) {
      throw new AlephaError("PKCE verification failed");
    }

    // Last, so a redemption refused above leaves the code to whoever holds
    // the verifier. On the provider rather than through the primitive, which
    // answers "first" to every caller once caching is switched off.
    const redemptions = await this.usedCodes.provider.incr(
      this.usedCodes.container,
      jti,
      1,
      120_000,
    );
    if (redemptions !== 1) {
      throw new AlephaError("Authorization code already used");
    }
    return {
      userId: payload.sub as string,
      scopes: (payload.scopes as string[]) ?? [],
      resource: payload.resource as string | undefined,
      nonce: payload.nonce as string | undefined,
    };
  }
}
