import { $env, $hook, $inject, Alepha, AlephaError, z } from "alepha";
import {
  RealmProvider,
  SessionAudits,
  type UserEntity,
  UserService,
} from "alepha/api/users";
import { CacheProvider } from "alepha/cache";
import { DateTimeProvider } from "alepha/datetime";
import { $logger } from "alepha/logger";
import {
  $issuer,
  type IssuerPrimitive,
  type UserAccount,
} from "alepha/security";
import {
  BadRequestError,
  ConflictError,
  NotFoundError,
  ServerSiteGateProvider,
} from "alepha/server";
import { ServerAuthProvider } from "alepha/server/auth";
import type { Cookies } from "alepha/server/cookies";

import type { LorePersona } from "../shared/lorePersonaSchema.ts";
import {
  type LorePersonasSnapshot,
  lorePersonasSnapshotSchema,
} from "../shared/lorePersonasSnapshotSchema.ts";
import { LORE_PERSONA_PATH } from "../shared/personaPaths.ts";
import { PersonaTicketCodec } from "../shared/PersonaTicketCodec.ts";
import type { PersonaTicket } from "../shared/personaTicketSchema.ts";

const envSchema = z.object({
  LORE_PERSONA_KEY: z
    .text({
      description:
        "The copy's persona key, written by Lore: what persona sign-in tickets are signed with.",
    })
    .optional(),
  LORE_PERSONA_MODE: z
    .text({
      description:
        "Who may sign in as a persona: agents (Lore's tickets), written by Lore on a deployed copy, or local (tickets, and the login page's persona picker), for a local build bound to a loopback SERVER_HOST only. Unset: off.",
    })
    .optional(),
  LORE_PERSONAS: z
    .text({
      // "long" (1024) refused a run of sixteen personas at boot.
      size: "rich",
      description:
        "The personas a local build's login page offers, in local mode only: set by Lore's test and explore runs.",
    })
    .optional(),
  SERVER_HOST: z
    .text({ description: "The address the server binds." })
    .optional(),
});

declare module "alepha" {
  interface Hooks {
    /**
     * A persona is about to be signed in (#E186): its account exists, is
     * enabled and carries its role; the session is not open yet. The app's
     * per-persona setup goes here (role assignments, a team profile, the
     * persona's attributes). Throwing refuses the sign-in.
     */
    "lore:persona:signIn:before": {
      user: UserEntity;
      persona: LorePersona;
      realm: string;
    };
  }
}

/**
 * The tokens minted by {@link PersonaSignInService.tokensFor}, alongside the
 * persona's user record (#Q5643).
 */
export interface PersonaTokenSignInResult {
  user: UserEntity;
  access_token: string;
  refresh_token?: string;
  expires_in?: number;
}

/**
 * Signs a persona in with no password (#E186): from a ticket Lore minted, or,
 * on a local build in `local` mode, from the login page's persona picker.
 *
 * ## Modes
 *
 * - `agents`: tickets only. What Lore writes into a deployed copy.
 * - `local`: tickets, and the picker's id-only POST (#Q5259). Refused at
 *   boot unless the server binds a loopback address (`SERVER_HOST`
 *   `127.0.0.1`, `::1` or `localhost`), so no reachable host offers it.
 *   A loopback bind is not enough behind a proxy on the same host (Bay's
 *   own deploy binds 127.0.0.1), so the picker is offered, and its POST
 *   taken, only on a request that came straight to the loopback address
 *   ({@link direct}, #Q5278).
 * - `public`, which let anyone reaching a deployed copy's login page pick a
 *   persona, is gone: refused at boot, naming `agents`.
 *
 * ## The account is the persona's own, never somebody else's
 *
 * It is found by its `lore-persona` identity
 * (`providerUserId = "<realm>:<Lore persona id>"`), never by e-mail. Created
 * on first use with no password at all, so no credentials identity exists to
 * guess; repaired on later uses (re-enabled, e-mail, name and role brought in
 * line) rather than duplicated when the persona's e-mail changes in Lore. An
 * e-mail already used in the realm by an account without that identity
 * refuses the sign-in, named: an existing account is never adopted, signed
 * into, or has its roles changed.
 *
 * ## Replay
 *
 * A ticket's `jti` is counted in the app's cache provider until the ticket
 * expires, and a second use is refused. Where that store is per isolate (a
 * memory cache on Workers), a replay inside the ticket's 60 seconds on
 * another isolate is accepted: the ticket leaves the URL at once through the
 * redirect, and the response carries `Referrer-Policy: no-referrer` and
 * `Cache-Control: no-store`.
 */
export class PersonaSignInService {
  protected readonly alepha = $inject(Alepha);
  protected readonly env = $env(envSchema);
  protected readonly log = $logger();
  protected readonly dateTime = $inject(DateTimeProvider);
  protected readonly codec = $inject(PersonaTicketCodec);

  /**
   * The identity provider name a persona's account is found by.
   */
  public static readonly PROVIDER = "lore-persona";

  /**
   * The cache name replayed tickets are counted under.
   */
  public static readonly JTI_CACHE = "lore:persona:jti";

  /**
   * The addresses `local` mode accepts as `SERVER_HOST`.
   */
  public static readonly LOOPBACK_HOSTS: ReadonlySet<string> = new Set([
    "127.0.0.1",
    "::1",
    "localhost",
  ]);

  /**
   * The copy's mode. Anything unknown reads as `off`, and so does `local`
   * on a server that does not bind a loopback address (refused at boot).
   */
  public mode(): "off" | "agents" | "local" {
    const mode = String(this.env.LORE_PERSONA_MODE ?? "").trim();
    if (!this.env.LORE_PERSONA_KEY) return "off";
    if (mode === "agents") return mode;
    if (mode === "local" && this.loopback()) return mode;
    return "off";
  }

  /**
   * Whether the server binds a loopback address only.
   */
  public loopback(): boolean {
    const host = String(this.env.SERVER_HOST ?? "")
      .trim()
      .toLowerCase()
      .replace(/^\[(.*)\]$/, "$1");
    return PersonaSignInService.LOOPBACK_HOSTS.has(host);
  }

  /**
   * The headers a proxy adds to a request it forwards. A request carrying
   * one did not come straight to this server.
   */
  public static readonly PROXY_HEADERS: readonly string[] = [
    "forwarded",
    "x-forwarded-for",
    "x-forwarded-host",
    "x-forwarded-proto",
    "x-forwarded-port",
    "x-forwarded-server",
    "x-forwarded-prefix",
    "via",
    "x-real-ip",
    "cf-connecting-ip",
    "true-client-ip",
  ];

  /**
   * Whether a request came straight to this server on a loopback name: no
   * proxy header, and a `Host` of `127.0.0.1`, `::1` or `localhost` (any
   * port). The picker of `local` mode answers such a request only, so a
   * copy that sets `local` itself behind a proxy (Bay binds 127.0.0.1 and
   * proxies a public domain to it) offers it to nobody (#Q5278).
   */
  public direct(headers: Record<string, string | undefined>): boolean {
    for (const name of PersonaSignInService.PROXY_HEADERS) {
      if (headers[name] !== undefined) return false;
    }
    const host = String(headers.host ?? "")
      .trim()
      .toLowerCase();
    if (!host) return false;
    let name: string;
    try {
      name = new URL(`http://${host}`).hostname.replace(/^\[(.*)\]$/, "$1");
    } catch {
      return false;
    }
    return PersonaSignInService.LOOPBACK_HOSTS.has(name);
  }

  /**
   * The personas the login page's picker offers, `local` mode only.
   */
  public snapshot(): LorePersonasSnapshot | undefined {
    if (this.mode() !== "local" || !this.env.LORE_PERSONAS) return undefined;
    try {
      const parsed = lorePersonasSnapshotSchema.safeParse(
        JSON.parse(String(this.env.LORE_PERSONAS)),
      );
      return parsed.success ? (parsed.data as LorePersonasSnapshot) : undefined;
    } catch {
      return undefined;
    }
  }

  /**
   * Boot: an app that installs persona sign-in has an `alepha/api/users`
   * realm, or it is told why not. The route is opened on the site gate,
   * since a ticket is its own credential.
   */
  protected readonly onStart = $hook({
    on: "start",
    handler: () => {
      if (this.alepha.isBrowser()) return;
      const realms = this.alepha.has(RealmProvider)
        ? this.alepha.inject(RealmProvider).getRealms()
        : [];
      if (realms.length === 0) {
        throw new AlephaError(
          "@alepha/lore/personas signs a persona into an account of an `alepha/api/users` realm, and this app declares none. Declare one with `$realm()` (alepha/api/users), or do not install AlephaLorePersonas.",
        );
      }
      const asked = String(this.env.LORE_PERSONA_MODE ?? "").trim();
      if (asked === "public") {
        throw new AlephaError(
          "LORE_PERSONA_MODE=public is no longer supported: a deployed copy never lets a visitor of its login page pick a persona. Use agents (Lore's tickets: Open as, lore persona signin, the loginAs fixture), or local on a build bound to 127.0.0.1.",
        );
      }
      if (asked === "local" && !this.loopback()) {
        throw new AlephaError(
          `LORE_PERSONA_MODE=local signs anyone reaching the login page in as a persona, so it runs only on a server bound to a loopback address (SERVER_HOST 127.0.0.1, ::1 or localhost), not ${this.env.SERVER_HOST ? `'${this.env.SERVER_HOST}'` : "an unset SERVER_HOST"}. A deployed copy uses agents.`,
        );
      }
      this.alepha.inject(ServerSiteGateProvider).allow(LORE_PERSONA_PATH);
      const mode = this.mode();
      if (mode !== "off") this.log.info(`Persona sign-in on (${mode})`);
    },
  });

  /**
   * The ticket, verified and spent, or a 404 that says nothing about why: a
   * caller probing the route learns no more from a forged ticket than from
   * a copy in `off` mode.
   */
  public async spend(token: string): Promise<PersonaTicket> {
    const key = this.env.LORE_PERSONA_KEY;
    if (this.mode() === "off" || !key) {
      throw new NotFoundError("Not found");
    }
    const now = Math.floor(this.dateTime.nowMillis() / 1000);
    const result = await this.codec.verify(token, String(key), now);
    if (!result.ok) {
      this.log.warn(`Persona ticket refused: ${result.reason}`);
      throw new NotFoundError("Not found");
    }
    const ticket = result.ticket;
    const ttl = Math.max(
      1_000,
      (ticket.exp + PersonaTicketCodec.SKEW_SECONDS - now) * 1000,
    );
    const uses = await this.alepha
      .inject(CacheProvider)
      .incr(PersonaSignInService.JTI_CACHE, ticket.jti, 1, ttl);
    if (uses > 1) {
      this.log.warn("Persona ticket refused: replayed");
      throw new NotFoundError("Not found");
    }
    return ticket;
  }

  /**
   * A picker card's persona: refused unless the mode is `local`, the
   * request came straight to the loopback address ({@link direct}), and the
   * persona is in the snapshot.
   */
  public fromCard(
    id: string,
    headers: Record<string, string | undefined>,
  ): LorePersona {
    if (!this.direct(headers)) throw new NotFoundError("Not found");
    const persona = this.snapshot()?.personas.find((it) => it.id === id);
    if (!persona) throw new NotFoundError("Not found");
    return persona;
  }

  /**
   * Find or create the persona's account, run the app's hook, open the
   * cookie session.
   */
  public async signIn(
    persona: LorePersona,
    cookies: Cookies,
    via: "ticket" | "card",
  ): Promise<UserEntity> {
    const { realm, user, issuer } = await this.prepare(persona);

    await this.alepha.inject(ServerAuthProvider).establishSession(
      this.toAccount(user, realm),
      issuer,
      // The realm's own provider that every `$realm` registers, so a
      // refresh finds it; a persona has no login button of its own.
      "passkey",
      cookies,
      realm,
    );

    await this.audit(user, persona, realm, via);
    return user;
  }

  /**
   * Find or create the persona's account, run the app's hook, and mint its
   * session tokens instead of setting cookies (#Q5643).
   *
   * For token-based clients (such as a proxy or mobile app holding session
   * tokens rather than the realm's cookies): runs the exact same account,
   * hook and audit path as {@link signIn}.
   */
  public async tokensFor(
    persona: LorePersona,
    via = "tokens",
  ): Promise<PersonaTokenSignInResult> {
    const { realm, user, issuer } = await this.prepare(persona);
    const tokens = await issuer.createToken(this.toAccount(user, realm));
    await this.audit(user, persona, realm, via);
    return {
      user,
      access_token: tokens.access_token,
      refresh_token: tokens.refresh_token,
      expires_in: tokens.expires_in,
    };
  }

  /**
   * Shared pre-session step for {@link signIn} and {@link tokensFor}:
   * resolve realm, create or repair the persona's account, run the app's
   * `lore:persona:signIn:before` hook, and locate the realm's issuer.
   *
   * The account is read again after the hook, which is where an app assigns
   * further roles: a session made from the row read before it would hold only
   * the persona's own role until its token renews (#Q6088).
   */
  protected async prepare(persona: LorePersona): Promise<{
    realm: string;
    user: UserEntity;
    issuer: IssuerPrimitive;
  }> {
    const realms = this.alepha.inject(RealmProvider);
    const realm = realms.getRealm(persona.realm || undefined);
    const account = await this.accountOf(persona, realm.name);

    await this.alepha.events.emit("lore:persona:signIn:before", {
      user: account,
      persona,
      realm: realm.name,
    });

    return {
      realm: realm.name,
      user: await realms.userRepository(realm.name).getById(account.id),
      issuer: this.issuerOf(realm.name),
    };
  }

  protected async audit(
    user: UserEntity,
    persona: LorePersona,
    realm: string,
    via: string,
  ): Promise<void> {
    if (this.alepha.has(SessionAudits)) {
      await this.alepha.inject(SessionAudits).auth.log("login", {
        userId: user.id,
        userEmail: user.email ?? undefined,
        userRealm: realm,
        resourceId: user.id,
        description: `Persona signed in (${via})`,
        metadata: {
          provider: PersonaSignInService.PROVIDER,
          persona: persona.id,
          via,
        },
      });
    }
  }

  /**
   * The persona's own account, created or repaired, never another one.
   */
  protected async accountOf(
    persona: LorePersona,
    realm: string,
  ): Promise<UserEntity> {
    const realms = this.alepha.inject(RealmProvider);
    const users = realms.userRepository(realm);
    const identities = realms.identityRepository(realm);
    const providerUserId = `${realm}:${persona.id}`;
    const email = persona.email.trim().toLowerCase();
    const { firstName, lastName } = this.nameOf(persona.name);
    const roles = persona.role ? [persona.role] : undefined;

    const identity = await identities.findOne({
      where: {
        provider: { eq: PersonaSignInService.PROVIDER },
        providerUserId: { eq: providerUserId },
      },
    });
    const owner = await users.findOne({
      where: { realm: { eq: realm }, email: { eq: email } },
    });

    if (identity) {
      const user = await users.findOne({
        where: { id: { eq: identity.userId }, realm: { eq: realm } },
      });
      if (!user) {
        throw new BadRequestError(
          `The account of persona ${persona.name} is not in realm '${realm}'.`,
        );
      }
      if (owner && owner.id !== user.id) {
        throw new ConflictError(
          `Persona ${persona.name} cannot take the e-mail ${email}: another account of realm '${realm}' already uses it.`,
        );
      }
      return await users.updateById(user.id, {
        enabled: true,
        email,
        firstName,
        lastName,
        ...(roles ? { roles } : {}),
      });
    }

    if (owner) {
      throw new ConflictError(
        `Persona ${persona.name} cannot sign in: the e-mail ${email} belongs to an existing account of realm '${realm}' that is not this persona's. Lore never signs a persona into somebody else's account; give the persona another e-mail in Lore.`,
      );
    }

    // No password at all: no credentials identity exists to guess.
    const user = await this.alepha.inject(UserService).createUser(
      {
        email,
        firstName,
        lastName,
        emailVerified: true,
        ...(roles ? { roles } : {}),
      } as never,
      realm,
    );
    await identities.create({
      userId: user.id,
      provider: PersonaSignInService.PROVIDER,
      providerUserId,
    });
    return user;
  }

  protected issuerOf(realm: string): IssuerPrimitive {
    const issuer = this.alepha
      .primitives($issuer)
      .find((it) => it.name === realm);
    if (!issuer) {
      throw new AlephaError(`No issuer for realm '${realm}'.`);
    }
    return issuer;
  }

  protected toAccount(user: UserEntity, realm: string): UserAccount {
    const name =
      [user.firstName, user.lastName]
        .filter((it): it is string => !!it?.trim())
        .join(" ")
        .trim() || undefined;
    return {
      id: user.id,
      roles: user.roles,
      name,
      firstName: user.firstName,
      lastName: user.lastName,
      email: user.email,
      emailVerified: user.emailVerified,
      username: user.username,
      picture: user.picture,
      realm,
    } as UserAccount;
  }

  protected nameOf(name: string): { firstName: string; lastName?: string } {
    const words = name.trim().split(/\s+/);
    const firstName = words.shift() ?? name;
    return words.length
      ? { firstName, lastName: words.join(" ") }
      : { firstName };
  }
}
