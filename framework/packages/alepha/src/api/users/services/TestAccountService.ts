import { $env, $hook, $inject, Alepha, AlephaError, z } from "alepha";
import { CacheProvider } from "alepha/cache";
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
import { alephaServerAuthRoutes, ServerAuthProvider } from "alepha/server/auth";
import type { Cookies } from "alepha/server/cookies";

import { SessionAudits } from "../audits/SessionAudits.ts";
import type { UserEntity } from "../entities/users.ts";
import { RealmProvider } from "../providers/RealmProvider.ts";
import {
  type TestAccount,
  type TestAccountChoice,
  testAccountSchema,
} from "../schemas/testAccountSchema.ts";
import type { TestAccountTicket } from "../schemas/testAccountTicketSchema.ts";
import { TestAccountTicketCodec } from "./TestAccountTicketCodec.ts";
import { UserService } from "./UserService.ts";

declare module "alepha" {
  interface Hooks {
    /**
     * A test account is about to be signed in: its user exists, is enabled and
     * carries its role; the session is not open yet. The app's own setup goes
     * here (further roles, a membership, what `attributes` ask for).
     * Throwing refuses the sign-in.
     */
    "testAccount:signIn:before": {
      user: UserEntity;
      account: TestAccount;
      realm: string;
    };
  }
}

/**
 * Signs in accounts named by the environment, with no password. Registered by
 * `$realm({ features: { testAccounts: true } })` alone, and off until one of
 * two variables is set:
 *
 * - `TEST_ACCOUNTS`, a list the sign-in page offers. The boot is refused
 *   unless the server binds a loopback address, and a request that did not
 *   come straight to it ({@link direct}) is offered nothing: a proxy on the
 *   same machine may serve a public domain from a loopback bind.
 * - `TEST_ACCOUNTS_KEY`, for a deployed copy: links signed with it, each for
 *   one use within a minute. The sign-in page shows nothing.
 *
 * ## The user is the test account's own, never somebody else's
 *
 * It is found by its `test-account` identity, never by e-mail. Created on
 * first use with no password, so no credentials identity exists to guess, and
 * brought back in line on later uses. An e-mail an existing user of the realm
 * already has refuses the sign-in.
 *
 * ## Replay
 *
 * A ticket's `jti` is counted in the app's cache provider until the ticket
 * expires, and a second use is refused. With a memory cache that holds for one
 * process.
 */
export class TestAccountService {
  /**
   * The name of the identity a test account's user is found by, and of the
   * provider its session names.
   */
  public static readonly PROVIDER = "test-account";

  /**
   * The cache name spent tickets are counted under.
   */
  public static readonly TICKETS_CACHE = "api:users:test-account-tickets";

  public static readonly KEY_MIN_LENGTH = 32;

  public static readonly LOOPBACK_HOSTS: ReadonlySet<string> = new Set([
    "127.0.0.1",
    "::1",
    "localhost",
  ]);

  /**
   * The headers a proxy adds to a request it forwards.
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

  public static readonly envSchema = z.object({
    TEST_ACCOUNTS: z
      .text({
        size: "rich",
        description:
          'Accounts the sign-in page offers with no password, as a JSON list: [{"id":"ada","role":"admin"}]. Only on a server bound to a loopback SERVER_HOST.',
      })
      .optional(),
    TEST_ACCOUNTS_KEY: z
      .text({
        description:
          "What the links that sign a test account in are signed with, at least 32 characters. Whoever holds it signs in as anyone it names.",
      })
      .optional(),
    SERVER_HOST: z
      .text({ description: "The address the server binds." })
      .optional(),
  });

  protected readonly alepha = $inject(Alepha);
  protected readonly env = $env(TestAccountService.envSchema);
  protected readonly log = $logger();
  protected readonly codec = $inject(TestAccountTicketCodec);
  protected readonly cache = $inject(CacheProvider);
  protected readonly gate = $inject(ServerSiteGateProvider);
  protected readonly realms = $inject(RealmProvider);
  protected readonly userService = $inject(UserService);
  protected readonly serverAuth = $inject(ServerAuthProvider);

  protected accounts: TestAccount[] = [];

  /**
   * Whether the environment turns test accounts on, either way: for an app
   * that refuses to start with them in a hardened profile.
   */
  public get enabled(): boolean {
    return !!this.env.TEST_ACCOUNTS || !!this.env.TEST_ACCOUNTS_KEY;
  }

  protected readonly onStart = $hook({
    on: "start",
    handler: () => {
      const { TEST_ACCOUNTS: list, TEST_ACCOUNTS_KEY: key } = this.env;
      if (list) {
        if (!this.loopback(this.env.SERVER_HOST)) {
          throw new AlephaError(
            `TEST_ACCOUNTS lets anyone reaching the sign-in page in, so it needs a server bound to a loopback address: SERVER_HOST is ${this.env.SERVER_HOST ? `"${this.env.SERVER_HOST}"` : "not set"}, set it to 127.0.0.1. A deployed copy takes TEST_ACCOUNTS_KEY and signed links instead.`,
          );
        }
        this.accounts = this.parse(list);
      }
      if (key) {
        if (key.length < TestAccountService.KEY_MIN_LENGTH) {
          throw new AlephaError(
            `TEST_ACCOUNTS_KEY must be at least ${TestAccountService.KEY_MIN_LENGTH} characters: whoever guesses it signs in as anyone.`,
          );
        }
        // A ticket is its own credential, so its route answers before the
        // gate. Without a key there is no ticket, and nothing to open.
        this.gate.allow(alephaServerAuthRoutes.testAccount);
      }
      if (this.enabled) {
        this.log.info(
          `Test accounts on (${[list && "sign-in page", key && "signed links"].filter(Boolean).join(", ")})`,
        );
      }
    },
  });

  protected parse(list: string): TestAccount[] {
    try {
      return z.array(testAccountSchema).parse(JSON.parse(list));
    } catch (error) {
      throw new AlephaError(
        'TEST_ACCOUNTS is not a JSON list of accounts: [{"id":"ada","role":"admin"}]',
        { cause: error },
      );
    }
  }

  protected loopback(host: string | undefined): boolean {
    return TestAccountService.LOOPBACK_HOSTS.has(
      (host ?? "")
        .trim()
        .toLowerCase()
        .replace(/^\[(.*)\]$/, "$1"),
    );
  }

  /**
   * Whether a request came straight to this server on a loopback name: no
   * proxy header, and a `Host` of `127.0.0.1`, `::1` or `localhost`.
   */
  public direct(headers: Record<string, string | undefined>): boolean {
    if (
      TestAccountService.PROXY_HEADERS.some((name) => headers[name] != null)
    ) {
      return false;
    }
    const host = headers.host?.trim();
    return (
      !!host &&
      URL.canParse(`http://${host}`) &&
      this.loopback(new URL(`http://${host}`).hostname)
    );
  }

  /**
   * What the sign-in page of `realm` offers the sender of `headers`.
   */
  public choices(
    realm: string,
    headers: Record<string, string | undefined>,
  ): TestAccountChoice[] {
    if (this.accounts.length === 0 || !this.direct(headers)) {
      return [];
    }
    return this.accounts
      .filter((it) => this.realms.getRealm(it.realm).name === realm)
      .map((it) => ({
        id: it.id,
        name: this.nameOf(it),
        ...(it.title ? { title: it.title } : {}),
      }));
  }

  /**
   * The account of `TEST_ACCOUNTS` a visitor of the sign-in page picked.
   */
  public pick(
    id: string,
    headers: Record<string, string | undefined>,
  ): TestAccount {
    const account = this.direct(headers)
      ? this.accounts.find((it) => it.id === id)
      : undefined;
    if (!account) {
      throw new NotFoundError("Not found");
    }
    return account;
  }

  /**
   * The ticket, verified and spent, or a 404 that does not say why: whoever
   * probes the route learns no more from a forged ticket than from an app
   * with no key.
   */
  public async spend(token: string): Promise<TestAccountTicket> {
    const key = this.env.TEST_ACCOUNTS_KEY;
    if (!key) {
      throw new NotFoundError("Not found");
    }
    const { ticket, refused } = await this.codec.verify(token, key);
    if (!ticket) {
      this.log.warn(`Test account ticket refused: ${refused}`);
      throw new NotFoundError("Not found");
    }
    const uses = await this.cache.incr(
      TestAccountService.TICKETS_CACHE,
      ticket.jti,
      1,
      this.codec.remaining(ticket) * 1000,
    );
    if (uses > 1) {
      this.log.warn("Test account ticket refused: replayed");
      throw new NotFoundError("Not found");
    }
    return ticket;
  }

  /**
   * Find or create the account's user, run the app's hook, open the cookie
   * session.
   */
  public async signIn(
    account: TestAccount,
    cookies: Cookies,
  ): Promise<UserEntity> {
    const { realm, user, issuer } = await this.prepare(account);
    await this.serverAuth.establishSession(
      this.toUserAccount(user),
      issuer,
      TestAccountService.PROVIDER,
      cookies,
      realm,
    );
    await this.audit(user, account, realm);
    return user;
  }

  /**
   * The same sign-in, answered as tokens rather than cookies: for a client
   * that keeps the session itself (a mobile app, a proxy).
   */
  public async tokensFor(account: TestAccount): Promise<{
    user: UserEntity;
    access_token: string;
    refresh_token?: string;
    expires_in?: number;
  }> {
    const { realm, user, issuer } = await this.prepare(account);
    const tokens = await issuer.createToken(this.toUserAccount(user));
    await this.audit(user, account, realm);
    return {
      user,
      access_token: tokens.access_token,
      refresh_token: tokens.refresh_token,
      expires_in: tokens.expires_in,
    };
  }

  protected async prepare(account: TestAccount): Promise<{
    realm: string;
    user: UserEntity;
    issuer: IssuerPrimitive;
  }> {
    const realm = this.realms.getRealm(account.realm);
    if (!realm.features.testAccounts) {
      throw new BadRequestError(
        `Realm '${realm.name}' takes no test account: set features: { testAccounts: true } on it.`,
      );
    }
    const issuer = this.alepha
      .primitives($issuer)
      .find((it) => it.name === realm.name);
    if (!issuer) {
      throw new AlephaError(`No issuer for realm '${realm.name}'.`);
    }

    const user = await this.userOf(account, realm.name);
    await this.alepha.events.emit("testAccount:signIn:before", {
      user,
      account,
      realm: realm.name,
    });

    return {
      realm: realm.name,
      // Read again: the hook is where an app assigns further roles, and the
      // session is made from them.
      user: await this.realms.userRepository(realm.name).getById(user.id),
      issuer,
    };
  }

  /**
   * The account's own user, created or brought in line, never another one.
   */
  protected async userOf(
    account: TestAccount,
    realm: string,
  ): Promise<UserEntity> {
    const users = this.realms.userRepository(realm);
    const identities = this.realms.identityRepository(realm);
    const key = {
      provider: TestAccountService.PROVIDER,
      providerUserId: `${realm}:${account.id}`,
    };
    const [firstName = account.id, ...rest] = this.nameOf(account).split(/\s+/);
    const profile = {
      email: this.emailOf(account),
      firstName,
      lastName: rest.join(" ") || undefined,
      ...(account.role ? { roles: [account.role] } : {}),
    };

    const identity = await identities.findOne({
      where: {
        provider: { eq: key.provider },
        providerUserId: { eq: key.providerUserId },
      },
    });
    const holder = await users.findOne({
      where: { realm: { eq: realm }, email: { eq: profile.email } },
    });
    if (holder && holder.id !== identity?.userId) {
      throw new ConflictError(
        `Test account ${this.nameOf(account)} cannot sign in: the e-mail ${profile.email} belongs to another user of realm '${realm}', and a test account never signs into one. Give it another e-mail.`,
      );
    }
    if (identity) {
      return await users.updateById(identity.userId, {
        ...profile,
        enabled: true,
      });
    }

    const user = await this.userService.createUser(
      { ...profile, emailVerified: true } as never,
      realm,
    );
    await identities.create({ ...key, userId: user.id });
    return user;
  }

  protected async audit(
    user: UserEntity,
    account: TestAccount,
    realm: string,
  ): Promise<void> {
    await this.alepha.inject(SessionAudits).auth.log("login", {
      userId: user.id,
      userEmail: user.email ?? undefined,
      userRealm: realm,
      resourceId: user.id,
      description: "Test account signed in",
      metadata: {
        provider: TestAccountService.PROVIDER,
        account: account.id,
      },
    });
  }

  protected nameOf(account: TestAccount): string {
    return account.name?.trim() || account.id;
  }

  /**
   * `.invalid` is reserved (RFC 2606): no mail leaves for it.
   */
  protected emailOf(account: TestAccount): string {
    return (
      account.email?.trim().toLowerCase() ||
      `${account.id.toLowerCase().replace(/[^a-z0-9._-]+/g, "-")}@test-accounts.invalid`
    );
  }

  protected toUserAccount(user: UserEntity): UserAccount {
    return {
      ...user,
      name: [user.firstName, user.lastName].filter(Boolean).join(" "),
    } as UserAccount;
  }
}
