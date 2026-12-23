import { $atom, type Infer, z } from "alepha";

import {
  type SignInMethod,
  signInMethodSchema,
} from "../schemas/signInMethodSchema.ts";

/**
 * Tri-state field requirement for realm auth settings.
 *
 * - `"none"`: Field is disabled and not shown.
 * - `"optional"`: Field is shown but not required.
 * - `"required"`: Field is shown and required.
 */
export type FieldRequirement = "none" | "optional" | "required";

const fieldRequirement = (description: string) =>
  z.enum(["none", "optional", "required"]).describe(description);

/**
 * Username-specific field requirement, extending {@link FieldRequirement}
 * with an additional auto-derivation mode.
 *
 * - `"none"` / `"optional"` / `"required"`: same as {@link FieldRequirement}.
 * - `"email"`: Field is hidden in the registration UI and the value is
 *   auto-derived from the user's email at signup. Same handling on
 *   credentials and OAuth flows. See `UsernameSlugger` for the rule and
 *   collision behavior.
 */
export type UsernameFieldRequirement = FieldRequirement | "email";

const usernameFieldRequirement = (description: string) =>
  z.enum(["none", "optional", "required", "email"]).describe(description);

/**
 * Availability of a second authentication factor.
 *
 * - `"disabled"`: the method is not offered at all.
 * - `"optional"`: users may enroll, and are challenged once they have.
 * - `"required"`: the same, and the app's UI should push an unenrolled user
 *   through enrollment. It is not enforced at login: an account with nothing
 *   enrolled has no factor to be challenged on, and signs in on its password
 *   alone. `settings.mfa` in the realm config says the policy and
 *   `GET /users/me/mfa` (`totp.enabled`) whether this user meets it.
 *
 * A passkey is not an enrollment in any of these: it may clear a step TOTP
 * or an email code raised, and raises none by itself.
 */
export type SecondFactorRequirement = "disabled" | "optional" | "required";

const secondFactorRequirement = (description: string) =>
  z.enum(["disabled", "optional", "required"]).describe(description);

/**
 * Full realm auth configuration, the server's view.
 *
 * `serverOnly` because this is the unredacted record: `adminEmails` and
 * `adminUsernames` are the accounts auto-promoted to admin on login, and
 * `loginRateLimit` / `registrationIpMaxAttempts` describe exactly how much
 * brute force the realm tolerates. The browser gets `publicRealmSettingsSchema`
 * over `/realms/config` instead, an allow-list that names none of them. This
 * atom is never part of the hydration payload, and DevTools redacts its value.
 */
export const realmAuthSettingsAtom = $atom({
  name: "alepha.api.users.realmAuthSettings",
  schema: z.object({
    // Branding and display settings
    displayName: z
      .string()
      .describe("Display name shown on auth pages (e.g., 'Customer Portal')")
      .meta({ title: "Name", $control: { group: "Sign-in page" } })
      .optional(),
    description: z
      .string()
      .describe("Description shown on auth pages")
      .meta({ title: "Description", $control: { group: "Sign-in page" } })
      .optional(),
    logoUrl: z
      .string()
      .describe("Logo URL for auth pages")
      .meta({ title: "Logo address", $control: { group: "Sign-in page" } })
      .optional(),

    // Auth settings
    registrationAllowed: z
      .boolean()
      .describe("Enable user self-registration")
      .meta({
        title: "Open registration",
        $control: { group: "Registration" },
      }),
    email: fieldRequirement(
      "Email address field requirement for user accounts",
    ).meta({ title: "Email address", $control: { group: "Registration" } }),
    username: usernameFieldRequirement(
      "Username field requirement for user accounts",
    ),
    usernameRegExp: z
      .string()
      .describe(
        "Regular expression that usernames must match (if username is enabled)",
      )
      .meta({ title: "Username pattern", $control: { group: "Registration" } }),
    usernameBlocklist: z
      .array(z.text())
      // Open-ended: the admin types new entries (#Q3424).
      .meta({
        description:
          "Usernames that the slugger / manual registration must reject. " +
          "Default empty so apps can register `admin`/`root`/`me`/etc. if " +
          "they want; populate it explicitly for handles you want to keep " +
          "off-limits.",
        title: "Blocked usernames",
        $control: { createNewEntry: true, group: "Registration" },
      }),
    phoneNumber: fieldRequirement(
      "Phone number field requirement for user accounts",
    ).meta({ title: "Phone number", $control: { group: "Registration" } }),
    verifyEmailRequired: z
      .boolean()
      .describe("Require email verification for user accounts")
      .meta({
        title: "Verify the email address",
        $control: { group: "Registration" },
      }),
    trustProviderEmail: z
      .boolean()
      .describe(
        "Whether an OAuth2 provider that does NOT send an `email_verified` claim " +
          "is trusted about the address anyway. A provider that sends the claim is " +
          "always believed, `false` included. Turn this off for realms that accept " +
          "logins from providers where anyone can claim an address they do not own.",
      ),
    verifyPhoneRequired: z
      .boolean()
      .describe("Require phone verification for user accounts")
      .meta({
        title: "Verify the phone number",
        $control: { group: "Registration" },
      }),
    firstNameLastName: fieldRequirement(
      "First and last name field requirement for user accounts",
    ).meta({
      title: "First and last name",
      $control: { group: "Registration" },
    }),
    resetPasswordAllowed: z
      .boolean()
      .describe("Enable forgot password functionality")
      .meta({ title: "Password reset", $control: { group: "Sign-in" } }),
    captchaRequired: z
      .boolean()
      .describe(
        "Require captcha verification on registration and on the step that sends an email sign-in code, not on the password form, which `loginRateLimit` covers (needs a CaptchaProvider registered, e.g. TurnstileCaptchaProvider)",
      )
      .meta({ title: "Captcha", $control: { group: "Sign-in" } }),
    adminEmails: z
      .array(z.email())
      // Open-ended: the admin types new entries (#Q3424).
      .meta({
        description:
          "List of email addresses that are automatically promoted to admin role on login",
        $control: { createNewEntry: true },
      }),
    adminUsernames: z
      .array(z.text())
      // Open-ended: the admin types new entries (#Q3424).
      .meta({
        description:
          "List of usernames that are automatically promoted to admin role on login. " +
          "The first account to register one of these names gets the role, so " +
          "register it first or close registration.",
        $control: { createNewEntry: true },
      }),
    defaultRoles: z
      .array(z.string())
      // Open-ended: the admin types new entries (#Q3424).
      .meta({
        description: "Default roles assigned to newly registered users",
        $control: { createNewEntry: true },
      }),
    verifyEmailUrl: z
      .string()
      .describe(
        "Base URL for email verification links (used when verification method is 'link'). Token and email are appended as query params.",
      )
      .meta({
        title: "Verification link address",
        $control: { group: "Registration" },
      })
      .optional(),
    passwordPolicy: z
      .object({
        minLength: z
          .integer()
          .min(1)
          .describe("Minimum password length")
          .meta({ title: "Minimum length" })
          .default(8),
        requireUppercase: z
          .boolean()
          .describe("Require at least one uppercase letter")
          .meta({ title: "Uppercase letter" }),
        requireLowercase: z
          .boolean()
          .describe("Require at least one lowercase letter")
          .meta({ title: "Lowercase letter" }),
        requireNumbers: z
          .boolean()
          .describe("Require at least one number")
          .meta({ title: "Number" }),
        requireSpecialCharacters: z
          .boolean()
          .describe("Require at least one special character")
          .meta({ title: "Special character" }),
      })
      .meta({ title: "Password rules" }),
    loginRateLimit: z
      .object({
        ipMaxAttempts: z
          .integer()
          .min(1)
          .describe("Max failed login attempts per IP before temporary lockout")
          .meta({ title: "Per IP address" })
          .default(15),
        accountMaxAttempts: z
          .integer()
          .min(1)
          .describe(
            "Max failed login attempts per account before temporary lockout",
          )
          .meta({ title: "Per account" })
          .default(5),
        windowMs: z
          .integer()
          .min(1000)
          .describe("Rate limit window duration")
          .meta({ title: "Counted over", $control: { unit: "ms" } })
          .default(15 * 60 * 1000),
      })
      .meta({ title: "Failed sign-ins" }),
    registrationIpMaxAttempts: z
      .integer()
      .min(1)
      .describe(
        "Max registration attempts per IP before temporary lockout. Default 10 protects against signup abuse; raise it in dev/e2e environments where a single localhost IP spawns many test users.",
      )
      .meta({
        title: "Registrations per IP address",
        $control: { group: "Registration" },
      })
      .default(10),
    mfa: z
      .object({
        totp: secondFactorRequirement(
          "Authenticator-app codes (TOTP, RFC 6238). 'optional' lets a user " +
            "enroll from their account page; 'required' asks the app's UI to " +
            "send an unenrolled user to enrollment, and is not enforced at " +
            "login. A passkey is not an enrollment.",
        ).meta({ title: "Authenticator app" }),
        emailCode: secondFactorRequirement(
          "One-time codes sent by email. Needs `features.notifications` and a " +
            "verified email address on the account. Weaker than TOTP: when " +
            "password reset also goes through email, a compromised mailbox is " +
            "both factors at once.",
        ).meta({ title: "Code by email" }),
      })
      .meta({ title: "Second factor" }),
    deviceTrust: z
      .boolean()
      .describe(
        "Ask an email code when a right password comes from a device the " +
          "account has not confirmed, before the session opens: against " +
          "credential stuffing. The confirmed device is remembered for " +
          "`deviceTrustDays`. Not asked of an account that clears a second " +
          "factor, nor of a passkey, code or OAuth sign-in. Needs " +
          "`features.notifications` and an email.",
      )
      .meta({ title: "Confirm new devices", $control: { group: "Sign-in" } })
      .default(false),
    deviceTrustDays: z
      .integer()
      .min(1)
      .max(400)
      .describe(
        "How long a device confirmed by `deviceTrust` stays trusted, in days",
      )
      .meta({
        title: "Trust a device for, in days",
        $control: { group: "Sign-in" },
      })
      .default(90),
    signIn: z
      .array(signInMethodSchema)
      .min(1)
      .refine(
        (methods) => new Set(methods).size === methods.length,
        "Each sign-in method may be listed once",
      )
      .describe(
        "The ways a person signs in, in any order: the sign-in page asks " +
          "for the address first and shows the method that account has. " +
          "'code' sends a one-time code by email, and a person's " +
          "first code creates their account (needs `features.notifications` " +
          "and an email). 'password' is the password form. 'passkey' lets a " +
          "user add a passkey from their account page, sign in with it and " +
          "nothing else, and clear a second-factor step with it; without it, " +
          "passkeys added before stay listed and removable, and sign in " +
          "nowhere. Without 'password', no password is asked, set, changed " +
          "or reset, and the password registration is closed.",
      )
      .meta({ title: "Sign-in methods", $control: { group: "Sign-in" } })
      .default(["password"]),
    passkeyRelyingParty: z
      .object({
        id: z
          .text({ maxLength: 253 })
          .describe(
            "The relying party id: a hostname, no scheme and no port. A " +
              "passkey is bound to it for life, so set it once to the " +
              "registrable domain an app spanning several subdomains shares " +
              "(`example.com` for `app.example.com` and `id.example.com`). " +
              "Defaults to the request's hostname.",
          )
          .optional(),
        name: z
          .text()
          .describe(
            "The name the device shows beside the passkey. Defaults to " +
              "`displayName`, else the realm's name.",
          )
          .optional(),
        origins: z
          .array(z.text({ maxLength: 2048 }))
          .describe(
            "Every origin a ceremony may come from, compared whole " +
              "(`https://app.example.com`). Defaults to the request's host, " +
              "compared by host whatever the scheme, since a proxy that ends " +
              "TLS without forwarding it makes the request look like http.",
          )
          .optional(),
      })
      .describe(
        "Where passkeys are bound and accepted from. Leave it out for an " +
          "app served on one hostname.",
      )
      .optional(),
    refreshToken: z
      .object({
        expirationIdle: z
          .integer()
          .min(1000)
          .describe(
            "Maximum time a refresh token may stay unused before being invalidated. " +
              "When set, sessions whose last refresh is older than this window are rejected and deleted, " +
              "even if the absolute `expiresAt` has not been reached. Recommended for SaaS auth posture " +
              "(SOC2/ISO27001). Leave undefined to disable idle invalidation (default).",
          )
          .meta({ title: "Sign out when unused for", $control: { unit: "ms" } })
          .optional(),
      })
      .meta({ title: "Sessions" }),
  }),
  default: {
    // for a fresh hello world setup, we accept registration and email login
    registrationAllowed: true,
    email: "required" as FieldRequirement,
    username: "none" as UsernameFieldRequirement,
    // Allow hyphens by default so the UsernameSlugger output (`ni-foures-testkv`)
    // matches without app overrides. Existing `[a-zA-Z0-9_]` usernames remain
    // valid because the new pattern is a strict superset.
    usernameRegExp: "^[a-zA-Z0-9_-]{3,30}$",
    usernameBlocklist: [] as string[],
    phoneNumber: "none" as FieldRequirement,
    verifyEmailRequired: false,
    verifyPhoneRequired: false,
    // The major providers (Google, Microsoft, Apple, GitHub) all send the
    // claim, so this only decides what happens with the ones that do not.
    trustProviderEmail: true,
    resetPasswordAllowed: false,
    captchaRequired: false,
    firstNameLastName: "none" as FieldRequirement,
    adminEmails: [],
    adminUsernames: [],
    defaultRoles: ["user"],
    passwordPolicy: {
      minLength: 8,
      requireUppercase: true,
      requireLowercase: true,
      requireNumbers: true,
      requireSpecialCharacters: false,
    },
    loginRateLimit: {
      ipMaxAttempts: 15,
      accountMaxAttempts: 5,
      windowMs: 15 * 60 * 1000,
    },
    registrationIpMaxAttempts: 10,
    mfa: {
      // Off by default: a second factor is a deployment decision, and turning
      // one on silently would lock out every existing account.
      totp: "disabled" as SecondFactorRequirement,
      emailCode: "disabled" as SecondFactorRequirement,
    },
    // A password only, so an upgrade changes nothing: the saas preset
    // scaffolds `["password", "passkey"]`.
    signIn: ["password"] as SignInMethod[],
    // Off: a realm without mail must keep booting.
    deviceTrust: false,
    deviceTrustDays: 90,
    refreshToken: {
      // expirationIdle: undefined, opt-in
    },
  },
  serverOnly: true,
});

export type RealmAuthSettings = Infer<typeof realmAuthSettingsAtom.schema>;

/**
 * The realm settings that live in code only, never in the runtime parameter
 * `api.realms.<name>`.
 *
 * Each one decides who an account is or what it may do: the roles every new
 * account gets, who is promoted to admin, whether a provider's email links an
 * account, the passkey relying party (changing it breaks every passkey) and
 * the identity field. A stored parameter row wins over the code from the first
 * time an admin opens Parameters, so a key left there would let a stored row
 * keep, or widen, what the code says: anyone able to edit parameters could
 * hand every new account more roles, and a change in code would never reach
 * an instance with a row.
 *
 * The realm always reads them from its compiled settings; the parameter's
 * schema leaves them out, and a stored row that still carries them is
 * migrated to drop them.
 */
export const realmCodeOnlySettingKeys = [
  "defaultRoles",
  "adminEmails",
  "adminUsernames",
  "trustProviderEmail",
  "passkeyRelyingParty",
  "username",
] as const;

export type RealmCodeOnlySettingKey = (typeof realmCodeOnlySettingKeys)[number];

/**
 * The schema of the runtime parameter `api.realms.<name>`: the realm settings
 * without {@link realmCodeOnlySettingKeys}.
 */
export const realmRuntimeSettingsSchema = realmAuthSettingsAtom.schema.omit({
  defaultRoles: true,
  adminEmails: true,
  adminUsernames: true,
  trustProviderEmail: true,
  passkeyRelyingParty: true,
  username: true,
});

export type RealmRuntimeSettings = Infer<typeof realmRuntimeSettingsSchema>;

/**
 * Drops the code-only keys from a settings object, keeping the rest as is.
 */
export const withoutCodeOnlySettings = <T extends Record<string, unknown>>(
  settings: T,
): Omit<T, RealmCodeOnlySettingKey> => {
  const copy: Record<string, unknown> = { ...settings };
  for (const key of realmCodeOnlySettingKeys) delete copy[key];
  return copy as Omit<T, RealmCodeOnlySettingKey>;
};

/**
 * The code-only keys of a realm's compiled settings, the keys absent left
 * absent.
 */
export const codeOnlySettingsOf = (
  settings: RealmAuthSettings,
): Partial<Pick<RealmAuthSettings, RealmCodeOnlySettingKey>> => {
  const picked: Record<string, unknown> = {};
  for (const key of realmCodeOnlySettingKeys) {
    if (settings[key] !== undefined) picked[key] = settings[key];
  }
  return picked as Partial<Pick<RealmAuthSettings, RealmCodeOnlySettingKey>>;
};
