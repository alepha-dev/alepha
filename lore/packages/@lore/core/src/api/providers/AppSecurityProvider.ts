import { $env, $inject, Alepha, z } from "alepha";
import { InvitationRegistrationService } from "alepha/api/organizations";
import { $realm } from "alepha/api/users";

/**
 * Realm configuration for Lore — identities, session policy, enabled
 * user-module features.
 *
 * **Only the realm lives here.** Project access gates
 * (`assertMember` / `assertOwner` / `isMember`) are in
 * `ProjectSecurityService`. `$realm` registers services into the container
 * from inside the field initializer below, so any class declaring it becomes
 * a hub: everything that injected it for an authorization check also dragged
 * in realm registration, and `LoreFileAccessProvider` doing so closed a cycle
 * back into this class's own construction.
 */
export class AppSecurityProvider {
  protected readonly alepha = $inject(Alepha);

  env = $env(
    z.object({
      ADMIN_EMAIL: z.email().optional(),
      // When set, lore registers `TurnstileCaptchaProvider` in `main.server.ts`
      // and the register flow gates on a Turnstile token. When absent, the
      // realm advertises `captchaRequired: false` so the client doesn't try to
      // render a widget it can't satisfy.
      TURNSTILE_SITE_KEY: z.text({ secret: false }).optional(),
      // Per-IP registration cap. Defaults to the framework default (10).
      // E2E test env bumps this to 1000 so a single localhost IP doesn't
      // burn through the limit while the suite runs.
      REGISTRATION_IP_MAX_ATTEMPTS: z
        .integer()
        .min(1)
        .meta({ secret: false })
        .optional(),
      // Whether self-registration is open when the realm has never been
      // configured from the admin Parameters page. See the note on
      // `registrationAllowed` below for why this is a boot-time default and
      // not a live switch.
      REGISTRATION_ALLOWED: z.boolean().meta({ secret: false }).optional(),
      // The SMTP host, read here only as a yes/no: everything that completes
      // by sending mail is off until there is somewhere to send it. The
      // transport's own variables live in `NodemailerEmailProvider`, and
      // `main.server.ts` registers that module on the same condition.
      EMAIL_HOST: z.text({ secret: false }).optional(),
      // Override for {@link emailEnabled}, for a deployment whose transport
      // this class cannot see.
      EMAIL_ENABLED: z.boolean().meta({ secret: false }).optional(),
    }),
  );

  /**
   * Whether mail can actually leave this instance.
   *
   * Two transports satisfy it, and neither looks like the other: SMTP, which
   * announces itself with `EMAIL_HOST`, and the Cloudflare `send_email`
   * binding, which `AlephaEmailCloudflare` substitutes on Workers and which
   * carries no environment variable at all. Reading `EMAIL_HOST` alone would
   * have declared the DEPLOYED instance mail-less.
   *
   * `EMAIL_ENABLED` overrides both. It exists for a transport neither test
   * can see - a sidecar relay, a provider substituted in code - and it is
   * what the e2e suite sets: mail there is delivered to
   * `${DATA_DIR}/emails`, which the suite reads, so the instance genuinely
   * can deliver even though no SMTP host exists.
   *
   * Everything gated on this is frozen into the settings row on first read,
   * like the rest of the block below.
   */
  protected get emailEnabled(): boolean {
    return (
      this.env.EMAIL_ENABLED ??
      (!!this.env.EMAIL_HOST || this.alepha.isServerless())
    );
  }

  realm = $realm({
    features: {
      apiKeys: true,
      avatars: true,
      notifications: true,
      // OAuth 2.1 authorization server — lets MCP clients (Claude) connect
      // to `/mcp` via Dynamic Client Registration instead of a pasted
      // `?api_key=` query string. The legacy api-key path stays working.
      oauth: true,
      // Mints a `$parameter` named `api.realms.users` (`api.realms.default`
      // until #Q2264 renamed the default realm; the migration carried the
      // stored override across) over the whole
      // settings object below, which `RealmProvider.getSettings()` then reads
      // in preference to the literal. An owner flips `registrationAllowed`
      // from the admin Parameters page with no redeploy.
      //
      // ⚠️ **The settings below become boot-time DEFAULTS, not the live
      // values.** The first time an admin opens the Parameters page, the
      // whole object is written to the `parameters` table as v1
      // ("Auto-seeded from compiled defaults", `ParameterProvider`
      // `getCurrentWithDefault`). From that moment, editing anything in this
      // block changes nothing on a deployed instance: the stored row wins.
      // Env-derived keys (`captchaRequired`, `registrationIpMaxAttempts`,
      // `registrationAllowed`, `verifyEmailRequired`,
      // `resetPasswordAllowed`) are frozen the same way, so adding
      // `TURNSTILE_SITE_KEY` or `EMAIL_HOST` to a running instance also
      // means flipping the matching field in admin.
      //
      // Six keys are the exception, read from this block always and never
      // stored (`realmCodeOnlySettingKeys`, #Q4782): `defaultRoles`,
      // `adminEmails`, `adminUsernames`, `trustProviderEmail`,
      // `passkeyRelyingParty` and `username`. So `ADMIN_EMAIL` applies on
      // the next boot, and a change of the roles a new account gets reaches
      // every instance with its deploy.
      parameters: true,
    },
    settings: {
      username: "email",
      usernameBlocklist: ["admin", "root", "me", "api", "support", "system"],
      // Both complete only by delivering a code, so both stay off until mail
      // can leave the box. A fresh container with no mail server would
      // otherwise register an account and then park the operator on a
      // "check your inbox" screen, for a mail written to a file on disk.
      //
      // Same env-derived shape as `registrationAllowed` below, and frozen
      // the same way: adding a transport to a running instance also means
      // turning these two on from the admin Parameters page.
      resetPasswordAllowed: this.emailEnabled,
      verifyEmailRequired: this.emailEnabled,
      // Sign in by email code first, then a password, then a passkey. The
      // code is the sign-up too, so the separate register page is not
      // linked from the sign-in page. Without mail it cannot be sent, and the
      // realm would refuse to boot, so a box with no transport keeps the
      // password and the passkey. Frozen into the settings row like the two
      // above: an instance that gains a transport turns it on from the admin
      // Parameters page.
      signIn: this.emailEnabled
        ? ["code", "password", "passkey"]
        : ["password", "passkey"],
      captchaRequired: !!this.env.TURNSTILE_SITE_KEY,
      // Open by default, on lore.alepha.app and in the self-hosted image
      // alike. The image bakes no `REGISTRATION_ALLOWED` at all: the
      // operator registers, `bootstrapFirstUser` below makes that first
      // account the administrator, and they close registration in one click
      // from admin.
      //
      // Shipping closed was tried on paper and reversed. Its failure mode is
      // unrecoverable: if the empty-table exception ever failed to apply (a
      // restored volume, a leftover row, a bug), the operator would meet
      // "Registration is not available. Please contact your administrator"
      // on their own machine while BEING the administrator, with no route
      // out through the UI at all.
      //
      // This is a default and not a gate: once the parameter row exists the
      // env var is inert, and the switch lives in admin. Setting it after
      // first boot is a no-op, which is the intended shape: a self-hosted
      // operator closes an instance permanently from the UI, not by editing
      // a compose file nobody re-reads.
      registrationAllowed: this.env.REGISTRATION_ALLOWED !== false,
      // Omitted, never `undefined`, when the env var is unset: an explicit
      // `undefined` overrides the realm's default of 10, the first boot seeds
      // it into the parameter row as is, and `$rateLimit` refuses a limit
      // that is not an integer, so every registration answered 500 (#Q2645).
      ...(this.env.REGISTRATION_IP_MAX_ATTEMPTS
        ? {
            registrationIpMaxAttempts: Number(
              this.env.REGISTRATION_IP_MAX_ATTEMPTS,
            ),
          }
        : {}),
      adminEmails: this.env.ADMIN_EMAIL ? [this.env.ADMIN_EMAIL] : [],
      // Nothing stored on a new account: `guest`, the default role below,
      // reaches every token on its own, and `user` is added by an admin
      // (#Q4775). Code only (#Q4782), so no stored row can widen it.
      defaultRoles: [],
      // Sliding idle window: a session (web login or OAuth/MCP connection)
      // unused for 30 days is invalidated even before the absolute ceiling.
      // Actively-used connections keep refreshing and never hit this.
      refreshToken: {
        expirationIdle: 30 * 24 * 60 * 60 * 1000,
      },
    },
    issuer: {
      /**
       * Every new account is a `guest` (#Q4775, folio #F1580): it can be
       * invited into a project and work there, and send feedback, but it
       * creates no project and never runs the assistant, which spends the
       * instance's AI key. An admin promotes it to `user` from Admin > Users.
       *
       * ⚠️ A `default: true` role is added to EVERY token, whatever the
       * account stores, and roles are a union: so `user` must not be
       * default, or nobody would be a guest. Accounts created before this
       * keep their stored `user`. A role the realm does not declare is
       * dropped from the token, which is why all three are declared here.
       */
      roles: [
        {
          name: "admin",
          description: "Administers the instance: every permission.",
          permissions: [{ name: "*" }],
        },
        {
          name: "guest",
          default: true,
          description:
            "Every account. Works in the projects it is invited to; creates no project and has no assistant.",
          permissions: [
            {
              name: "*",
              ownership: true,
              exclude: ["admin:*", "project:create", "ai:chat"],
            },
          ],
        },
        {
          name: "user",
          description:
            "Creates projects and uses the assistant in the projects it belongs to.",
          permissions: [
            {
              name: "*",
              ownership: true,
              exclude: ["admin:*"],
            },
          ],
        },
      ],
      settings: {
        // Absolute ceiling: even a continuously-used session must re-auth
        // after 180 days. Pairs with `expirationIdle` above — active
        // connections live up to here, abandoned ones die at 30 days idle.
        refreshToken: {
          expiration: [180, "days"],
        },
      },
    },
    identities: {
      github: true,
      google: true,
      credentials: true,
    },
    /**
     * The self-hosted story: whoever registers first on a fresh instance
     * owns it. No seed command, no `ADMIN_PASSWORD` in shell history.
     *
     * ⚠️ **Off on Workers, and the framework refuses it there rather than
     * ignoring it**, so this expression is what keeps lore.alepha.app
     * booting. On a Worker the lookup would run on every isolate forever,
     * and a freshly deployed instance with an empty table would hand admin
     * to whoever registered first. The deployed instance grants its
     * administrator through `adminEmails` (`ADMIN_EMAIL`) instead.
     */
    bootstrapFirstUser: !this.alepha.isServerless(),
    /**
     * What makes the switch above usable rather than merely present.
     *
     * With registration closed, an invited stranger would otherwise have no
     * way in at all: Lore invites by email, and accepting needs an account.
     * The seam lets exactly the invited address through, on the strength of
     * the token in its own invitation mail (or, on OAuth, of a provider that
     * has verified the address).
     *
     * Resolved lazily inside the closure rather than injected as a field.
     * `$realm` registers services from inside a field initializer, so a class
     * that declares it and also injects a service becomes a hub in the
     * dependency graph - the same shape that closed a cycle through
     * `LoreFileAccessProvider` and put `ProjectSecurityService` in its own
     * file.
     */
    isPreAuthorized: (context) =>
      this.alepha.inject(InvitationRegistrationService).preAuthorize(context),
  });
}
