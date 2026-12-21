import {
  $env,
  $hook,
  $inject,
  Alepha,
  AlephaError,
  type Middleware,
} from "alepha";
import { CryptoProvider, SecretProvider } from "alepha/crypto";
import { DateTimeProvider } from "alepha/datetime";
import { $logger } from "alepha/logger";

import { UnauthorizedError } from "../errors/UnauthorizedError.ts";
import type { ServerReply } from "../helpers/ServerReply.ts";
import type { ServerRequest } from "../interfaces/ServerRequest.ts";
import { siteGateEnvSchema } from "../schemas/siteGateEnvSchema.ts";
import {
  type BasicCredential,
  ServerBasicAuth,
} from "../services/ServerBasicAuth.ts";
import { ServerHealthProvider } from "./ServerHealthProvider.ts";
import { ServerRouterProvider } from "./ServerRouterProvider.ts";

/**
 * The site gate: the whole site behind HTTP basic auth, turned on by the
 * environment alone.
 *
 * - `SITE_GATE_USERNAME` and `SITE_GATE_PASSWORD` both set: on.
 * - Neither: off, and this provider does nothing.
 * - Only one: the app refuses to start, since a gate half configured is a
 *   gate someone believes is on.
 *
 * No primitive to declare: the app's code is the same in every environment,
 * and a hosted copy (a staging, a demo) is protected by setting two variables
 * and redeploying, with no rebuild.
 *
 * ## What it does
 *
 * - Registers one check on every route (`/*`), SSR pages and `$serve` static
 *   files included.
 * - Accepts `Authorization: Basic`, or `x-site-gate: <username>:<password>` for
 *   a script whose `Authorization` carries a bearer token. Either is removed
 *   from the request once checked, so the app's own authentication never sees
 *   it.
 * - Once passed, sets a gate cookie (`HttpOnly`, `Secure`, `SameSite=Lax`,
 *   signed with a key derived from `SITE_GATE_PASSWORD` and `APP_SECRET`), so
 *   a browser is not asked again and a password change voids every cookie.
 *   {@link pass} sets it from a module that admitted a visitor another way.
 * - Leaves open the prefixes modules declare with {@link allow}: the health
 *   probes `/health`, `/healthz`, `/readyz` and `/livez` by default, since a
 *   supervisor probing a protected copy has no password. `/version` stays
 *   gated.
 *
 * ## Limit on Cloudflare Workers
 *
 * A Worker serves the files of `dist/public` (bundles, images and prerendered
 * pages) from Cloudflare's asset layer before the worker runs, so the gate
 * covers what the worker serves (server-rendered pages, API, `$serve` routes)
 * and those files stay public.
 */
export class ServerSiteGateProvider {
  /**
   * The gate cookie's name.
   */
  public static readonly COOKIE = "alepha_site_gate";

  /**
   * How long a passed gate lasts in a browser, in seconds: 30 days.
   */
  public static readonly COOKIE_MAX_AGE = 30 * 24 * 60 * 60;

  protected readonly env = $env(siteGateEnvSchema);
  protected readonly alepha = $inject(Alepha);
  protected readonly log = $logger();
  protected readonly crypto = $inject(CryptoProvider);
  protected readonly dateTime = $inject(DateTimeProvider);
  protected readonly basic = $inject(ServerBasicAuth);
  protected readonly router = $inject(ServerRouterProvider);

  /**
   * Path prefixes the gate lets through, declared by modules.
   */
  protected readonly openPrefixes = new Set<string>([
    "/health",
    "/healthz",
    "/readyz",
    ServerHealthProvider.LIVENESS_PATH,
  ]);

  protected cookieKey?: Promise<string>;
  protected secrets?: SecretProvider;

  /**
   * Whether the gate is on: both variables are set.
   */
  public get enabled(): boolean {
    return !!this.credential();
  }

  /**
   * Opens a path prefix: `/_lore/persona` lets through `/_lore/persona` and
   * everything under it, not `/_lore/personas`. A module calls it for a route
   * whose own credential replaces the gate's (a signed ticket, a webhook
   * signature).
   */
  public allow(prefix: string): void {
    const clean = `/${prefix.replace(/^\/+/, "").replace(/\/+$/, "")}`;
    this.openPrefixes.add(clean);
  }

  /**
   * Whether `pathname` is under an open prefix.
   */
  public isOpen(pathname: string): boolean {
    for (const prefix of this.openPrefixes) {
      if (
        pathname === prefix ||
        pathname.startsWith(prefix === "/" ? "/" : `${prefix}/`)
      ) {
        return true;
      }
    }
    return false;
  }

  /**
   * Sets the gate cookie on `reply`, so the browser that receives it passes
   * the gate from now on. For a module that admitted a visitor through a
   * credential of its own (a valid signed ticket). Does nothing while the
   * gate is off.
   */
  public async pass(reply: ServerReply): Promise<void> {
    if (!this.enabled) return;
    const expires =
      Math.floor(this.dateTime.nowMillis() / 1000) +
      ServerSiteGateProvider.COOKIE_MAX_AGE;
    const signature = await this.crypto.hmac(String(expires), await this.key());
    const cookie = [
      `${ServerSiteGateProvider.COOKIE}=${expires}.${signature}`,
      "Path=/",
      `Max-Age=${ServerSiteGateProvider.COOKIE_MAX_AGE}`,
      "HttpOnly",
      "Secure",
      "SameSite=Lax",
    ].join("; ");
    reply.headers["set-cookie"] = [
      ...(reply.headers["set-cookie"] ?? []),
      cookie,
    ];
  }

  /**
   * Whether the request carries a valid gate cookie: signed with the current
   * key, and not expired.
   */
  public async hasPassed(
    request: Pick<ServerRequest, "headers">,
  ): Promise<boolean> {
    const value = this.readCookie(request.headers.cookie);
    if (!value) return false;
    const dot = value.indexOf(".");
    if (dot <= 0) return false;
    const expires = Number(value.slice(0, dot));
    if (
      !Number.isInteger(expires) ||
      expires * 1000 <= this.dateTime.nowMillis()
    ) {
      return false;
    }
    return this.crypto.verifyHmac(
      String(expires),
      value.slice(dot + 1),
      await this.key(),
    );
  }

  /**
   * Turned on at configure, before the listener binds: an app with one of the
   * two variables set never starts.
   */
  protected readonly configure = $hook({
    on: "configure",
    handler: () => {
      const { SITE_GATE_USERNAME, SITE_GATE_PASSWORD } = this.env;
      if (!!SITE_GATE_USERNAME !== !!SITE_GATE_PASSWORD) {
        throw new AlephaError(
          SITE_GATE_USERNAME
            ? "SITE_GATE_USERNAME is set but SITE_GATE_PASSWORD is not: the site gate needs both, or neither."
            : "SITE_GATE_PASSWORD is set but SITE_GATE_USERNAME is not: the site gate needs both, or neither.",
        );
      }
      if (!this.enabled) return;
      // Only while the gate is on: the cookie key needs APP_SECRET, and an app
      // with no gate must not start requiring one because this provider
      // exists in every server.
      this.secrets = this.alepha.inject(SecretProvider);
      this.router.pushMiddleware("/*", [this.middleware()]);
      this.log.info("Site gate on: every route asks for the site credential");
    },
  });

  protected credential(): BasicCredential | undefined {
    const { SITE_GATE_USERNAME, SITE_GATE_PASSWORD } = this.env;
    if (!SITE_GATE_USERNAME || !SITE_GATE_PASSWORD) return undefined;
    return {
      username: String(SITE_GATE_USERNAME),
      password: String(SITE_GATE_PASSWORD),
    };
  }

  /**
   * The cookie's signing key: the credential, keyed by `APP_SECRET`. A new
   * password is a new key, which voids every cookie signed with the old one.
   */
  protected key(): Promise<string> {
    const credential = this.credential();
    this.cookieKey ??= this.crypto.hmac(
      `site-gate:${credential?.username}:${credential?.password}`,
      (this.secrets ??= this.alepha.inject(SecretProvider)).secretKey,
    );
    return this.cookieKey;
  }

  protected readCookie(header: string | undefined): string | undefined {
    if (!header) return undefined;
    for (const part of header.split(";")) {
      const eq = part.indexOf("=");
      if (eq === -1) continue;
      if (part.slice(0, eq).trim() === ServerSiteGateProvider.COOKIE) {
        return part.slice(eq + 1).trim();
      }
    }
    return undefined;
  }

  /**
   * A browser that answered the prompt sends the gate's credential as
   * `Authorization: Basic` on every request, and the app's authentication
   * turns a session cookie into a bearer token only when `Authorization` is
   * empty. So before it reads the request, the gate's own credential (never
   * an app's `$basicAuth` one) moves to `x-site-gate`, where the check below
   * reads it.
   */
  protected readonly onRequest = $hook({
    on: "server:request:before",
    handler: ({ request }) => {
      const expected = this.credential();
      if (!expected || !request.headers.authorization?.startsWith("Basic ")) {
        return;
      }
      const read = this.basic.read(request.headers);
      if (
        read?.source === "authorization" &&
        this.basic.matches(read.credential, expected)
      ) {
        request.headers[ServerBasicAuth.HEADER] =
          `${read.credential.username}:${read.credential.password}`;
        delete request.headers.authorization;
      }
    },
  });

  /**
   * The check every route runs while the gate is on.
   */
  protected middleware(): Middleware {
    return (<T extends (...args: any[]) => any>(next: T): T =>
      (async (...args: any[]) => {
        const request = this.alepha.store.get("alepha.http.request");
        const expected = this.credential();
        if (
          !request?.headers ||
          !expected ||
          this.isOpen(request.url.pathname)
        ) {
          return next(...args);
        }

        const outcome = this.basic.verify(request.headers, expected);
        if (outcome === "valid") {
          if (request.reply && !(await this.hasPassed(request))) {
            await this.pass(request.reply);
          }
          return next(...args);
        }
        // A browser that passed the gate may still send a Basic credential
        // that is not the gate's: one of the app's own (`$basicAuth` on a
        // route, an API taking Basic). The cookie lets it through, and the
        // header goes on, untouched, to whoever asked for it.
        if (await this.hasPassed(request)) {
          return next(...args);
        }

        this.basic.challenge(request.reply, "Site");
        throw new UnauthorizedError(
          outcome === "missing"
            ? "Authentication required"
            : "Invalid credentials",
        );
      }) as unknown as T) as Middleware;
  }
}
