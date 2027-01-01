import * as React from "react";

void React;

import { AlephaError, SchemaValidationError, z } from "alepha";
import type { RealmConfig } from "alepha/api/users";
import { useAlepha, useInject } from "alepha/react";
import {
  type MfaChallenge,
  MfaRequiredError,
  PasskeyClient,
  useAuth,
} from "alepha/react/auth";
import { FormValidationError, useForm, useFormState } from "alepha/react/form";
import { useI18n } from "alepha/react/i18n";
import { useRouter } from "alepha/react/router";
import { HttpError, isHttpError } from "alepha/server";
import { AlertCircle, Fingerprint, Mail, User } from "lucide-react";
import {
  type ReactNode,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";

import { Alert, AlertDescription } from "../core/Alert.tsx";
import { Button } from "../core/Button.tsx";
import { Card, CardContent } from "../core/Card.tsx";
import { Separator } from "../core/Separator.tsx";
import { Control } from "../form/Control.tsx";
import { AuthCardFrame } from "./AuthCardFrame.tsx";
import { AuthFormColumn } from "./AuthFormColumn.tsx";
import { AuthLink } from "./AuthLink.tsx";
import { AuthLoginCode } from "./AuthLoginCode.tsx";
import { AuthLoginOtherMethods } from "./AuthLoginOtherMethods.tsx";
import { AuthLoginPasswordStep } from "./AuthLoginPasswordStep.tsx";
import { AuthLoginSlots } from "./AuthLoginSlots.ts";
import { AuthMfaStep } from "./AuthMfaStep.tsx";
import { AuthPasskeyAutofill } from "./AuthPasskeyAutofill.tsx";
import { AuthProviderButtons } from "./AuthProviderButtons.tsx";
import { AuthRealmHeader } from "./AuthRealmHeader.tsx";
import { AuthTestAccounts } from "./AuthTestAccounts.tsx";
import { safeRedirect } from "./safeRedirect.ts";
import {
  TurnstileWidget,
  type TurnstileWidgetHandle,
} from "./TurnstileWidget.tsx";
import { useSignInErrorMessage } from "./useSignInErrorMessage.ts";

export interface AuthLoginProps {
  /**
   * Realm configuration (credential providers + OAuth buttons that render).
   */
  realmConfig: RealmConfig;
  /**
   * Route to the registration page. When set, a "Sign up" link is shown.
   */
  registerPath?: string;
  /**
   * Route to the password-reset flow. When set, a "Forgot password?" link is shown.
   */
  resetPasswordPath?: string;
  /**
   * Layout variant.
   * - `centered` (default): single column, form centered on the viewport.
   * - `split`: two-pane on `lg`+: branded background panel on the left, form on the right. Collapses to centered on small screens.
   */
  variant?: "centered" | "split";
  /**
   * Background panel configuration for the `split` variant. Ignored for `centered`.
   * - `src`: image URL. When omitted, a neutral dot pattern is rendered.
   * - `overlay`: optional content drawn over the background (logo, tagline).
   */
  background?: {
    src?: string;
    overlay?: ReactNode;
  };
  /**
   * Custom logo node, rendered above the form. When provided, it replaces
   * the default `settings.logoUrl` <img>. Use this to inject a branded
   * component (e.g. with light/dark variants or an animation).
   */
  logo?: ReactNode;
  /**
   * Where the "Cancel" link under the form leads. Defaults to "/".
   *
   * Pass `false` to hide the link, for an application where every page
   * needs an account: there "/" only leads back to this page. It is
   * intentionally decoupled from the post-auth `?redirect=` target, which is
   * a protected destination the visitor has not reached yet.
   */
  cancelPath?: string | false;
}

/**
 * A method the second step may switch to.
 */
type SignInMethod = "password" | "code" | "passkey";

/**
 * Where the email-first page stands: the identifier step, or the method the
 * server chose for the account. `available` is every method the account may
 * use from there, the step's own included.
 */
type AuthLoginStep =
  | { kind: "identify" }
  | {
      kind: "password";
      identifier: string;
      available: SignInMethod[];
    }
  | {
      kind: "code";
      identifier: string;
      sentTo: string;
      cooldown: number;
      available: SignInMethod[];
    };

/**
 * The sign-in page.
 *
 * A realm whose `signIn` lists `code` gets the email-first page: one
 * identifier field (with passkey autofill), Continue, a passkey button and
 * the OAuth buttons; then the step `/_auth/start` chose for the account,
 * the password or the code already sent, with the account's other methods
 * behind one "Use another method" link. Any other realm gets the one-screen
 * form: identifier and password together, a passkey button, OAuth. The order
 * of `signIn` decides nothing: it says what is allowed, this page the
 * screen.
 */
export const AuthLogin = (props: AuthLoginProps) => {
  const auth = useAuth();
  const router = useRouter<any>();
  const { tr } = useI18n();
  const signInErrorMessage = useSignInErrorMessage();
  const redirect = safeRedirect(router.query.redirect);
  // Only when a module filled it: injecting it here would register it after
  // the container locked.
  const alepha = useAlepha();
  const slots = alepha.has(AuthLoginSlots)
    ? alepha.inject(AuthLoginSlots)
    : undefined;
  const error = router.query.error;

  /**
   * Set once the password has been accepted and a second factor is owed.
   * While it is set, the code step replaces the credentials form.
   */
  const [challenge, setChallenge] = useState<MfaChallenge>();
  const [step, setStep] = useState<AuthLoginStep>({ kind: "identify" });

  const credentialsProvider = props.realmConfig.authenticationMethods.find(
    (it) => it.type === "CREDENTIALS",
  );
  const settings = props.realmConfig.settings;
  const realm = props.realmConfig.realmName;

  const loginMethods = useMemo(() => {
    const methods: string[] = [];
    // `username: "email"` means the username is auto-derived from the email
    // server-side and never typed by the user: it's not a separate login
    // method from the user's perspective.
    if (settings.username !== "none" && settings.username !== "email") {
      methods.push("username");
    }
    if (settings.email !== "none") methods.push("email");
    if (settings.phoneNumber !== "none") methods.push("phone");
    return methods;
  }, [settings]);

  // The realm's sign-in methods. A missing list is the password alone, as
  // on the server. Their order decides nothing here.
  const listed = settings.signIn ?? ["password"];
  const emailFirst = listed.includes("code");
  const passwordUsable = listed.includes("password") && !!credentialsProvider;

  const identifierLabel = useMemo(() => {
    if (emailFirst) {
      // Step 1 always takes the email (a code realm has one); the others
      // are named after it.
      const username = loginMethods.includes("username");
      const phone = loginMethods.includes("phone");
      if (username && phone) {
        return tr("auth.login.emailUsernameOrPhone", {
          default: "Email, username or phone",
        });
      }
      if (username) {
        return tr("auth.login.emailOrUsername", {
          default: "Email or username",
        });
      }
      if (phone) {
        return tr("auth.login.emailOrPhone", { default: "Email or phone" });
      }
      return tr("auth.login.email", { default: "Email" });
    }
    if (loginMethods.length <= 1) {
      const m = loginMethods[0];
      if (m === "email") return tr("auth.login.email", { default: "Email" });
      if (m === "phone")
        return tr("auth.login.phone", { default: "Phone number" });
      return tr("auth.login.username", { default: "Username" });
    }
    return tr("auth.login.identifier", {
      default: "Username, email or phone",
    });
  }, [emailFirst, loginMethods, tr]);

  // What the identifier field says when it is submitted empty: an
  // instruction in the person's terms, never the schema key.
  const identifierRequired = useMemo(() => {
    if (loginMethods.length <= 1) {
      const m = loginMethods[0];
      if (m === "email")
        return tr("auth.login.emailRequired", {
          default: "Enter your email address",
        });
      if (m === "phone")
        return tr("auth.login.phoneRequired", {
          default: "Enter your phone number",
        });
      return tr("auth.login.usernameRequired", {
        default: "Enter your username",
      });
    }
    return tr("auth.login.identifierRequired", {
      default: "Enter your username, email or phone",
    });
  }, [loginMethods, tr]);

  // Mail icon when the identifier is purely an email; otherwise default user icon.
  const identifierIcon =
    loginMethods.length === 1 && loginMethods[0] === "email" ? Mail : User;

  // Pick the most-precise HTML autocomplete hint so password managers and
  // browser autofill (especially iOS Keychain) pair the identifier with the
  // saved password reliably. Mixed configs fall back to `username`, the
  // WHATWG-canonical hint for "the account identifier".
  const baseAutoComplete =
    loginMethods.length === 1
      ? loginMethods[0] === "email"
        ? "email"
        : loginMethods[0] === "phone"
          ? "tel"
          : "username"
      : "username";

  // Whether the browser can use a passkey is known only once mounted: the
  // server renders without it, and the first client render must match.
  const passkeyClient = useInject(PasskeyClient);
  // `useSyncExternalStore` reports the server snapshot (`false`) for the
  // server render and the hydration pass, then the browser's answer.
  const passkeySupported = useSyncExternalStore(
    () => () => {},
    () => passkeyClient.isSupported(),
    () => false,
  );

  // Passkeys, when the realm offers them and the browser can use them: a
  // button, and the identifier's autofill. `webauthn` is appended to the
  // computed hint, never in its place.
  const passkeysOffered = listed.includes("passkey") && passkeySupported;
  const identifierAutoComplete = passkeysOffered
    ? `${baseAutoComplete} webauthn`
    : baseAutoComplete;
  const autofillRef = useRef<AbortController | undefined>(undefined);
  const [autofillGeneration, setAutofillGeneration] = useState(0);
  const [passkeyError, setPasskeyError] = useState<string>();
  const [passkeyBusy, setPasskeyBusy] = useState(false);

  // The captcha guarding what sends a mail, when the realm asks for one:
  // Continue, which may send the code, and the password step's switch to a
  // code. One widget serves both, out of sight unless Cloudflare asks
  // something; a token the server checked is spent, so it is reset after.
  const captchaSiteKey = props.realmConfig.captchaSiteKey;
  const captchaRef = useRef<TurnstileWidgetHandle | null>(null);
  // Turnstile waits for the visitor's click: the button that waits for its
  // token is disabled then, not at work.
  const [challenged, setChallenged] = useState(false);
  // The widget's token, or the next one once Turnstile is done: the button
  // shows its loading state meanwhile.
  const captchaToken = async () =>
    captchaSiteKey ? await captchaRef.current?.token() : undefined;

  const afterSignIn = async () => {
    // `force: true` recreates the whole page state so every parent-layout
    // loader re-runs against the now-authenticated user. Without it, an
    // SPA push to a sibling under the same layout reuses the cached layout
    // layer and skips its loader, leaving `user`-gated bootstrap data
    // (e.g. the campaign list) stale/empty after sign-in.
    await router.push(safeRedirect(router.query.redirect), { force: true });
  };

  // One wording for a refused passkey, whichever ceremony reported it: the
  // button's or the identifier's autofill, which can settle first.
  const passkeyErrorMessage = (err: unknown): string =>
    isHttpError(err, 401)
      ? tr("auth.login.passkeyInvalid", {
          default: "That passkey could not sign you in.",
        })
      : err instanceof Error
        ? err.message
        : String(err);

  const signInWithPasskey = async () => {
    // Two concurrent `get` calls throw: the autofill one goes first.
    autofillRef.current?.abort();
    setPasskeyBusy(true);
    setPasskeyError(undefined);
    try {
      const tokens = await auth.loginPasskey({ realm });
      if (tokens) {
        await afterSignIn();
        return;
      }
    } catch (err) {
      if (err instanceof MfaRequiredError) {
        setChallenge(err.data);
        return;
      }
      setPasskeyError(passkeyErrorMessage(err));
    } finally {
      setPasskeyBusy(false);
    }
    setAutofillGeneration((it) => it + 1);
  };

  /**
   * The password grant, shared by the one-screen form and the password
   * step. Every refusal lands on the password field.
   */
  const signInWithPassword = async (identifier: string, password: string) => {
    if (!credentialsProvider) {
      throw new AlephaError("Credentials provider not configured");
    }
    try {
      await auth.login(credentialsProvider.name, {
        username: identifier,
        password,
        realm,
      });
      await afterSignIn();
    } catch (err) {
      // The password was right and the realm wants a second factor. Not a
      // failure: swap the form for the code step and carry on.
      if (err instanceof MfaRequiredError) {
        setChallenge(err.data);
        return;
      }
      // A 401 from the password grant is a refused password. Matched on the
      // status rather than on `INVALID_CREDENTIALS`, so any refusal of the
      // grant lands on the password field instead of the alert.
      if (isHttpError(err, 401)) {
        throw new FormValidationError({
          message: tr("auth.login.invalid", {
            default: "Invalid identifier or password",
          }),
          path: "/password",
        });
      }
      // Other 4xx are intentional, user-facing API errors: surface as-is.
      if (err instanceof HttpError && err.status < 500) {
        throw err;
      }
      // 5xx / unexpected: never show internals to the user. Log the real
      // cause and surface a generic message.
      console.error("Login failed:", err);
      throw new FormValidationError({
        message: tr("auth.login.error", {
          default: "Something went wrong. Please try again.",
        }),
        path: "/password",
      });
    }
  };

  const form = useForm({
    schema: z.object({
      identifier: z
        .string()
        .min(1)
        .meta({ requiredMessage: identifierRequired }),
      // No policy here: the server checks none on sign-in, and a password
      // set before the realm raised its minimum, or by an operator, must
      // still sign in. The request goes out and the server decides.
      password: z
        .string()
        .min(1)
        .meta({
          requiredMessage: tr("auth.login.passwordRequired", {
            default: "Enter your password",
          }),
        }),
    }),
    // Handled here: every error this form throws is rendered by the page itself,
    // under its field or in the alert above the form. Without an `onError`,
    // a mounted `ActionErrorToaster` toasted the same sentence a second time.
    onError: () => {},
    handler: async (data) => signInWithPassword(data.identifier, data.password),
  });

  /**
   * What this browser can use of the methods the server lists. The switch
   * to a code takes an address (`/_auth/code`), so it needs the identifier
   * to be one.
   */
  const usable = (methods: SignInMethod[], identifier: string) =>
    methods.filter((it) =>
      it === "passkey"
        ? passkeySupported
        : it === "password"
          ? passwordUsable
          : identifier.includes("@"),
    );

  const startForm = useForm({
    schema: z.object({
      identifier: z
        .string()
        .min(1)
        .meta({
          requiredMessage:
            loginMethods.length <= 1
              ? tr("auth.login.emailRequired", {
                  default: "Enter your email address",
                })
              : identifierRequired,
        }),
    }),
    // Shown under the field.
    onError: () => {},
    handler: async (data) => {
      const identifier = data.identifier.trim();
      try {
        const started = await auth.startSignIn(identifier, {
          captchaToken: await captchaToken(),
          realm,
        });
        if (started.next === "unknown") {
          throw new FormValidationError({
            message: identifier.startsWith("+")
              ? tr("auth.login.unknownPhone", {
                  default: "No account with this phone number",
                })
              : tr("auth.login.unknownUsername", {
                  default: "No account with this username",
                }),
            path: "/identifier",
          });
        }
        const available = usable([started.next, ...started.others], identifier);
        if (started.next === "password") {
          setStep({ kind: "password", identifier, available });
          return;
        }
        setStep({
          kind: "code",
          identifier,
          sentTo: started.sentTo ?? identifier,
          cooldown: started.cooldown ?? 0,
          available,
        });
      } catch (err) {
        if (err instanceof FormValidationError) {
          throw err;
        }
        // A 4xx is the server speaking to the person: an address no code
        // can reach, a captcha to solve, too many attempts.
        const message = signInErrorMessage(err);
        if (message) {
          throw new FormValidationError({ message, path: "/identifier" });
        }
        console.error("Sign-in start failed:", err);
        throw new FormValidationError({
          message: tr("auth.login.error", {
            default: "Something went wrong. Please try again.",
          }),
          path: "/identifier",
        });
      } finally {
        // A token is single-use: a fresh one for whatever sends next (a
        // retry, the password step's switch to a code).
        captchaRef.current?.reset();
      }
    },
  });

  // The switch of the second step to another method.
  const [switching, setSwitching] = useState<SignInMethod>();
  const [switchError, setSwitchError] = useState<string>();
  // Counts the ways out of the step: a switch still waiting for its captcha
  // when the person goes back to step 1 is dropped.
  const leftRef = useRef(0);
  const pick = async (method: SignInMethod) => {
    if (step.kind === "identify") return;
    setSwitchError(undefined);
    setPasskeyError(undefined);
    if (method === "passkey") {
      await signInWithPasskey();
      return;
    }
    if (method === "password") {
      setStep({
        kind: "password",
        identifier: step.identifier,
        available: step.available,
      });
      return;
    }
    setSwitching("code");
    const left = leftRef.current;
    try {
      const token = await captchaToken();
      if (left !== leftRef.current) return;
      const sent = await auth.sendSignInCode(step.identifier, {
        captchaToken: token,
        realm,
      });
      setStep({
        kind: "code",
        identifier: step.identifier,
        sentTo: sent.sentTo,
        cooldown: sent.cooldown,
        available: step.available,
      });
    } catch (err) {
      const message = signInErrorMessage(err);
      if (message) {
        setSwitchError(message);
      } else {
        console.error("Sending a sign-in code failed:", err);
        setSwitchError(
          tr("auth.login.codeSendFailed", {
            default: "Could not send a code. Try again in a moment.",
          }),
        );
      }
    } finally {
      setSwitching(undefined);
      captchaRef.current?.reset();
    }
  };

  const backToStart = () => {
    leftRef.current += 1;
    setStep({ kind: "identify" });
    setSwitchError(undefined);
    setPasskeyError(undefined);
  };

  const externalMethods = props.realmConfig.authenticationMethods.filter(
    (m) => m.type !== "CREDENTIALS",
  );

  // Autofocus the identifier field on mount - but only when it is the
  // *sole* way in. With OAuth/external buttons present we don't steal focus
  // (and trigger the browser's autofill popup) from a user who came to click
  // "Continue with ...".
  const autoFocusIdentifier = !externalMethods.length;

  // With an email code, Continue already signs a new address up, but nothing
  // on the page says so: the link does, and the register page runs the same
  // code flow. A realm with neither has no sign-up of its own to link.
  const showRegister =
    settings.registrationAllowed &&
    (listed.includes("password") || listed.includes("code"));

  const formState = useFormState(form, ["error", "loading"]);
  const startState = useFormState(startForm, ["loading"]);
  const formError =
    formState.error && !(formState.error instanceof SchemaValidationError)
      ? formState.error.message
      : undefined;
  // Step 1 or the one-screen form: what a module adds (`AuthLoginSlots`),
  // the OAuth buttons and the sign-up link live there, never on step 2.
  const firstStep = !challenge && step.kind === "identify";
  const oneScreen = !emailFirst && passwordUsable;
  const testAccounts = props.realmConfig.testAccounts ?? [];
  const showDivider =
    firstStep &&
    (emailFirst || oneScreen || passkeysOffered) &&
    (externalMethods.length > 0 || testAccounts.length > 0);
  // Propagate BOTH realm and the post-auth redirect to the register / reset
  // links: dropping `redirect` here strands a user who signs up mid-flow
  // (e.g. an OIDC authorize continuation) on the home page. Mirrors the
  // login-link construction in auth-register.
  const realmBit = realm ? `realm=${encodeURIComponent(realm)}` : "";
  const redirectBit =
    typeof router.query.redirect === "string" && router.query.redirect
      ? `redirect=${encodeURIComponent(router.query.redirect)}`
      : "";
  const linkQ = [realmBit, redirectBit].filter(Boolean).join("&");
  const realmQuery = linkQ ? `?${linkQ}` : "";
  const resetHref = settings.resetPasswordAllowed
    ? `${props.resetPasswordPath ?? "/auth/reset-password"}${realmQuery}`
    : undefined;

  const variant = props.variant ?? "centered";

  const passkeyButton = passkeysOffered && (
    <Button
      type="button"
      variant={emailFirst || oneScreen ? "outlined" : "solid"}
      loading={passkeyBusy}
      onClick={() => void signInWithPasskey()}
    >
      <Fingerprint className="size-4" />
      {tr("auth.login.passkey", {
        default: "Sign in with a passkey",
      })}
    </Button>
  );

  const otherMethods = step.kind !== "identify" && (
    <AuthLoginOtherMethods
      methods={step.available.filter((it) => it !== step.kind)}
      busy={switching ?? (passkeyBusy ? "passkey" : undefined)}
      waiting={challenged && switching === "code"}
      onPick={(method) => void pick(method)}
    />
  );

  // Directly above the button that waits for its token: Continue on step 1,
  // the switch to a code on the password step.
  const captcha = captchaSiteKey && (
    <TurnstileWidget
      ref={captchaRef}
      siteKey={captchaSiteKey}
      onInteractive={setChallenged}
      className="flex justify-center"
    />
  );

  const formColumn = (
    <AuthFormColumn>
      {props.logo ??
        (settings.logoUrl ? (
          <img
            src={settings.logoUrl}
            alt={settings.displayName || realm}
            className="bg-muted size-16 rounded-xl border object-cover shadow-sm"
          />
        ) : null)}
      <AuthRealmHeader settings={settings} realmName={realm} />
      <AuthCardFrame>
        <Card className="w-full">
          <CardContent className="flex flex-col gap-4">
            {(error || formError || passkeyError || switchError) && (
              <Alert variant="destructive">
                <AlertCircle className="size-4" />
                <AlertDescription>
                  {error || formError || passkeyError || switchError}
                </AlertDescription>
              </Alert>
            )}

            {challenge && (
              <AuthMfaStep
                challenge={challenge}
                onVerified={afterSignIn}
                onCancel={() => setChallenge(undefined)}
              />
            )}

            {/* Email-first, step 1: the identifier and Continue. */}
            {firstStep && emailFirst && (
              <form {...startForm.props} className="flex flex-col gap-4">
                <Control
                  label={identifierLabel}
                  input={startForm.input.identifier}
                  icon={identifierIcon}
                  autoComplete={identifierAutoComplete}
                  // oxlint-disable-next-line jsx-a11y/no-autofocus -- a caller-requested autofocus, see `autoFocus` in form/Control.tsx
                  autoFocus={autoFocusIdentifier}
                />
                {captcha}
                <Button
                  type="submit"
                  loading={startState.loading && !challenged}
                  disabled={startState.loading}
                >
                  {tr("auth.login.continue", { default: "Continue" })}
                </Button>
                {passkeyButton}
              </form>
            )}

            {/* Email-first, step 2: the password the account has. */}
            {!challenge && step.kind === "password" && (
              <AuthLoginPasswordStep
                identifier={step.identifier}
                resetHref={resetHref}
                onChange={backToStart}
                onSubmit={(password) =>
                  signInWithPassword(step.identifier, password)
                }
              >
                {step.available.includes("code") && captcha}
                {otherMethods}
              </AuthLoginPasswordStep>
            )}

            {/* Email-first, step 2: the code, already sent. */}
            {!challenge && step.kind === "code" && (
              <AuthLoginCode
                key={`${step.sentTo}:${step.cooldown}`}
                realm={realm}
                started={{ sentTo: step.sentTo, cooldown: step.cooldown }}
                onBack={backToStart}
                onSignedIn={afterSignIn}
                onChallenge={setChallenge}
              >
                {otherMethods}
              </AuthLoginCode>
            )}

            {/* No code: the one-screen form. */}
            {firstStep && oneScreen && (
              <form {...form.props} className="flex flex-col gap-4">
                <Control
                  label={identifierLabel}
                  input={form.input.identifier}
                  icon={identifierIcon}
                  autoComplete={identifierAutoComplete}
                  // oxlint-disable-next-line jsx-a11y/no-autofocus -- a caller-requested autofocus, see `autoFocus` in form/Control.tsx
                  autoFocus={autoFocusIdentifier}
                />
                <Control
                  label={tr("auth.login.password", {
                    default: "Password",
                  })}
                  input={form.input.password}
                  password
                />
                <Button type="submit" loading={formState.loading}>
                  {tr("auth.login.submit", { default: "Sign in" })}
                </Button>
                {resetHref && (
                  <AuthLink href={resetHref} className="self-center text-sm">
                    {tr("auth.login.forgot", {
                      default: "Forgot password?",
                    })}
                  </AuthLink>
                )}
                {passkeyButton}
              </form>
            )}

            {/* Neither code nor password: the passkey alone. */}
            {firstStep && !emailFirst && !oneScreen && passkeyButton}

            {firstStep && passkeysOffered && (emailFirst || oneScreen) && (
              <AuthPasskeyAutofill
                realm={realm}
                onController={(controller) => {
                  autofillRef.current = controller;
                }}
                generation={autofillGeneration}
                onSignedIn={afterSignIn}
                onError={(err) => {
                  // A second factor owed is the code step, as from the
                  // button, never an error.
                  if (err instanceof MfaRequiredError) {
                    setChallenge(err.data);
                    return;
                  }
                  // A passkey picked from the suggestions and refused by
                  // the server is the reader's act: said, as from the
                  // button. Anything else (a browser that refuses the
                  // silent ceremony, an options fetch that failed) came
                  // before anyone asked for a passkey: logged and dropped,
                  // and the button keeps its own errors.
                  if (isHttpError(err, 401)) {
                    setPasskeyError(passkeyErrorMessage(err));
                    return;
                  }
                  alepha.log?.debug("Passkey autofill unavailable", err);
                }}
              />
            )}

            {showDivider && (
              <div className="flex items-center gap-3">
                <Separator className="flex-1" />
                <span className="text-muted-foreground text-xs">
                  {tr("auth.login.or", { default: "OR" })}
                </span>
                <Separator className="flex-1" />
              </div>
            )}

            {firstStep && externalMethods.length > 0 && (
              <AuthProviderButtons
                methods={externalMethods}
                label={(provider) =>
                  tr("auth.login.continueWith", {
                    default: `Continue with ${provider}`,
                    args: [provider],
                  })
                }
                onPick={(name) => void auth.login(name, { redirect, realm })}
              />
            )}

            {firstStep && testAccounts.length > 0 && (
              <AuthTestAccounts accounts={testAccounts} redirect={redirect} />
            )}

            {/* Another way to sign in a module brings (`AuthLoginSlots`):
                a company's own portal. */}
            {firstStep &&
              slots?.methods.map((Slot, index) => (
                <Slot
                  key={index}
                  redirect={redirect}
                  divided={externalMethods.length + testAccounts.length > 0}
                />
              ))}

            {firstStep && showRegister && (
              <AuthLink
                href={`${props.registerPath ?? "/auth/register"}${realmQuery}`}
                className="self-center text-center text-sm"
              >
                {tr("auth.login.noAccount", {
                  default: "Don't have an account?",
                })}{" "}
                {tr("auth.login.signUp", { default: "Sign up" })}
              </AuthLink>
            )}
          </CardContent>
        </Card>
      </AuthCardFrame>
      {/* What modules put under the card (`AuthLoginSlots`): demo accounts
          to sign in as, a notice. Each renders nothing when it has nothing
          to say. */}
      {firstStep &&
        slots?.below.map((Slot, index) => (
          <Slot key={index} redirect={redirect} />
        ))}
      {props.cancelPath !== false && (
        <Button
          variant="minimal"
          nativeButton={false}
          render={<a href={props.cancelPath ?? "/"} />}
        >
          {tr("auth.login.cancel", { default: "Cancel" })}
        </Button>
      )}
    </AuthFormColumn>
  );

  if (variant === "split") {
    const bgSrc = props.background?.src;
    const dotPattern =
      "url(\"data:image/svg+xml,%3Csvg width='60' height='60' viewBox='0 0 60 60' xmlns='http://www.w3.org/2000/svg'%3E%3Cg fill='none' fill-rule='evenodd'%3E%3Cg fill='%23000000'%3E%3Cpath d='M36 34v-4h-2v4h-4v2h4v4h2v-4h4v-2h-4zm0-30V0h-2v4h-4v2h4v4h2V6h4V4h-4zM6 34v-4H4v4H0v2h4v4h2v-4h4v-2H6zM6 4V0H4v4H0v2h4v4h2V6h4V4H6z'/%3E%3C/g%3E%3C/g%3E%3C/svg%3E\")";
    return (
      <div className="flex min-h-svh">
        <div
          className="bg-muted relative hidden flex-col items-center justify-center overflow-hidden p-16 lg:flex lg:w-1/2"
          style={
            bgSrc
              ? {
                  backgroundImage: `url(${JSON.stringify(bgSrc)})`,
                  backgroundSize: "cover",
                  backgroundPosition: "center",
                }
              : undefined
          }
        >
          {!bgSrc && (
            <div
              aria-hidden
              className="absolute inset-0 opacity-[0.04] dark:opacity-[0.08]"
              style={{ backgroundImage: dotPattern }}
            />
          )}
          {props.background?.overlay && (
            <div className="relative z-10">{props.background.overlay}</div>
          )}
        </div>
        <div className="bg-background flex flex-1 items-center justify-center p-4 md:p-6">
          {formColumn}
        </div>
      </div>
    );
  }

  return (
    <div className="flex min-h-svh flex-1 items-center justify-center p-4 md:p-6">
      {formColumn}
    </div>
  );
};
