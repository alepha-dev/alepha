import * as React from "react";

void React;

import { AlephaError, SchemaValidationError, z } from "alepha";
import type {
  PasswordResetIntentResponse,
  RealmConfig,
  UserController,
} from "alepha/api/users";
import { resetPasswordRequestSchema } from "alepha/api/users";
import { useAction, useClient } from "alepha/react";
import { useForm, useFormState } from "alepha/react/form";
import { useI18n } from "alepha/react/i18n";
import { useRouter } from "alepha/react/router";
import { isHttpError } from "alepha/server";
import { AlertCircle, CheckCircle2, Info } from "lucide-react";
import { type ReactNode, useRef, useState } from "react";

import { Alert, AlertDescription } from "../core/Alert.tsx";
import { Button } from "../core/Button.tsx";
import { Card, CardContent } from "../core/Card.tsx";
import { Label } from "../core/Label.tsx";
import { Control } from "../form/Control.tsx";
import { iconFor } from "../form/iconHint.tsx";
import { InputOTP, InputOTPGroup, InputOTPSlot } from "../otp/InputOTP.tsx";
import { AuthCardFrame } from "./AuthCardFrame.tsx";
import { AuthFormColumn } from "./AuthFormColumn.tsx";
import { AuthRealmHeader } from "./AuthRealmHeader.tsx";
import { safeRedirect } from "./safeRedirect.ts";
import {
  TurnstileWidget,
  type TurnstileWidgetHandle,
} from "./TurnstileWidget.tsx";

export interface AuthResetPasswordProps {
  /**
   * Realm configuration (controls verification channel and password rules).
   */
  realmConfig: RealmConfig;
  /**
   * Route to the login page, used after a successful reset.
   */
  loginPath?: string;
  /**
   * Custom logo node, rendered above the form. When provided, it replaces
   * the default `settings.logoUrl` <img>. Use this to inject a branded
   * component (e.g. with light/dark variants or an animation).
   */
  logo?: ReactNode;
  /**
   * Where the "Cancel" link under the form leads. Defaults to the
   * `?redirect=` target of the URL, else "/".
   *
   * Pass `false` to hide the link, for an application where every page
   * needs an account: there the default only leads back to sign-in.
   */
  cancelPath?: string | false;
}

type Step = "email" | "code" | "password" | "success";

interface State {
  step: Step;
  intent?: PasswordResetIntentResponse;
  email?: string;
  code?: string;
}

export const AuthResetPassword = (props: AuthResetPasswordProps) => {
  const router = useRouter<any>();
  const { tr } = useI18n();
  const userCtrl = useClient<UserController>();
  const [state, setState] = useState<State>({ step: "email" });
  const [error, setError] = useState<string | null>(null);
  const [code, setCode] = useState("");
  const redirect = safeRedirect(router.query.redirect);

  const settings = props.realmConfig.settings;
  // Without a password in `signIn` the server ignores every reset, whatever
  // `resetPasswordAllowed` says. A missing `signIn` means `["password"]`.
  const passwordless = !(settings?.signIn ?? ["password"]).includes("password");
  const allowed = settings?.resetPasswordAllowed !== false && !passwordless;
  // Keep BOTH realm and the post-auth redirect on the "back to sign in"
  // links so a reset started mid-flow (OIDC continuation) resumes after
  // login. Mirrors auth-login / auth-register.
  const realmBit = props.realmConfig.realmName
    ? `realm=${encodeURIComponent(props.realmConfig.realmName)}`
    : "";
  const redirectBit =
    typeof router.query.redirect === "string" && router.query.redirect
      ? `redirect=${encodeURIComponent(router.query.redirect)}`
      : "";
  const linkQ = [realmBit, redirectBit].filter(Boolean).join("&");
  const realmQuery = linkQ ? `?${linkQ}` : "";

  /**
   * Captcha, mirroring the registration screen.
   *
   * `createPasswordResetIntent` rejects a request with no token whenever the
   * realm sets `captchaRequired`: it sends mail in our name, so it is gated
   * exactly like registration. Without a widget here the screen could not
   * satisfy that gate at all and every reset answered 400.
   */
  const captchaSiteKey = props.realmConfig.captchaSiteKey;
  const captchaRef = useRef<TurnstileWidgetHandle | null>(null);
  // Turnstile waits for the visitor's click: the button that waits for its
  // token is disabled then, not at work.
  const [challenged, setChallenged] = useState(false);

  /**
   * The token for a send: the widget's current one, or the next once
   * Turnstile is done (the button shows its loading state meanwhile).
   */
  const captchaToken = async () =>
    captchaSiteKey ? await captchaRef.current?.token() : undefined;

  /**
   * Turnstile tokens are single-use, and both the first send and every resend
   * hit the same gated endpoint. Re-arm the widget so the next request
   * carries a fresh one rather than a replay the server will refuse.
   */
  const consumeCaptcha = () => {
    if (!captchaSiteKey) return;
    captchaRef.current?.reset();
  };

  const emailForm = useForm({
    schema: resetPasswordRequestSchema,
    // Handled here: every error this form throws is rendered by the page itself,
    // under its field or in the alert above the form. Without an `onError`,
    // a mounted `ActionErrorToaster` toasted the same sentence a second time.
    onError: () => {},
    handler: async (data) => {
      setError(null);
      try {
        const intent = await userCtrl.createPasswordResetIntent({
          query: { userRealmName: props.realmConfig.realmName },
          body: {
            email: data.email,
            captchaToken: await captchaToken(),
          },
        });
        setState({ step: "code", intent, email: data.email });
      } finally {
        consumeCaptcha();
      }
    },
  });

  // The realm's own minimum, as the registration form reads it: the server
  // holds the new password to the same policy.
  const minLength = settings?.passwordPolicy?.minLength ?? 8;

  /**
   * Back to the code step, with the code cleared for a new one. The code is
   * only checked with the new password, so this is the way out of a
   * mistyped one.
   */
  const backToCode = (message: string | null) => {
    setError(message);
    setCode("");
    setState((s) => ({ ...s, step: "code", code: undefined }));
  };

  const passwordForm = useForm(
    {
      schema: z.object({
        password: z.string().min(minLength),
        confirmPassword: z.string().min(minLength),
      }),
      // Handled here: every error this form throws is rendered by the page itself,
      // under its field or in the alert above the form. Without an `onError`,
      // a mounted `ActionErrorToaster` toasted the same sentence a second time.
      onError: () => {},
      handler: async (data) => {
        if (data.password !== data.confirmPassword) {
          throw new AlephaError(
            tr("auth.reset.passwordsMismatch", {
              default: "Passwords do not match",
            }),
          );
        }
        if (!state.intent || !state.code) {
          throw new AlephaError(
            tr("auth.reset.invalidState", { default: "Invalid reset state" }),
          );
        }
        try {
          await userCtrl.completePasswordReset({
            body: {
              intentId: state.intent.intentId,
              code: state.code,
              newPassword: data.password,
            },
          });
        } catch (err) {
          // A refused code (wrong, expired or already used) cannot be fixed
          // on this step: every resubmit would send the same one. The
          // server checks the password policy first, and words its code
          // refusals with "verification code", so a policy refusal stays
          // here, on the password it is about.
          if (
            isHttpError(err, 400) &&
            /verification code/i.test((err as Error).message)
          ) {
            backToCode((err as Error).message);
            return;
          }
          throw err;
        }
        setState({ step: "success" });
      },
    },
    [state.intent, state.code],
  );

  const emailState = useFormState(emailForm, ["loading", "error"]);
  const passwordState = useFormState(passwordForm, ["loading", "error"]);
  const emailSubmitting = emailState.loading;
  const passwordSubmitting = passwordState.loading;
  // A handler that throws (mismatched passwords, a wrong code, a refused
  // captcha) lands in the form's error state, not in `error`; reading only
  // `loading` showed nothing at all after a failed submit.
  const submitError = [passwordState.error, emailState.error].find(
    (err) => err && !(err instanceof SchemaValidationError),
  )?.message;

  const handleCodeSubmit = () => {
    if (code.length === 6) {
      setError(null);
      setState((s) => ({ ...s, step: "password", code }));
    }
  };

  const resend = useAction<[]>(
    {
      handler: async ({ signal }) => {
        if (!state.email) return;
        setError(null);
        try {
          const intent = await userCtrl.createPasswordResetIntent(
            {
              query: { userRealmName: props.realmConfig.realmName },
              body: {
                email: state.email,
                captchaToken: await captchaToken(),
              },
            },
            { request: { signal } },
          );
          setState((s) => ({ ...s, intent }));
        } finally {
          consumeCaptcha();
        }
      },
      onError: (err) => {
        setError(
          err.message ||
            tr("auth.reset.resendFailed", {
              default: "Failed to resend code",
            }),
        );
      },
    },
    [state.email, props.realmConfig.realmName, userCtrl],
  );

  return (
    <div className="flex min-h-svh flex-1 items-center justify-center p-4 md:p-6">
      <AuthFormColumn>
        {props.logo ??
          (settings?.logoUrl ? (
            <img
              src={settings.logoUrl}
              alt={settings.displayName || props.realmConfig.realmName}
              className="bg-muted size-16 rounded-xl border object-cover shadow-sm"
            />
          ) : null)}
        <AuthRealmHeader
          settings={settings}
          realmName={props.realmConfig.realmName}
        />
        <AuthCardFrame>
          <Card className="w-full">
            <CardContent className="flex flex-col gap-4">
              {(error ?? submitError) && (
                <Alert variant="destructive">
                  <AlertCircle className="size-4" />
                  <AlertDescription>{error ?? submitError}</AlertDescription>
                </Alert>
              )}
              {!allowed ? (
                <>
                  <Alert>
                    <AlertCircle className="size-4" />
                    <AlertDescription>
                      {passwordless
                        ? tr("auth.reset.passwordless", {
                            default:
                              "Signing in here takes no password, so there is none to reset.",
                          })
                        : tr("auth.reset.disabled", {
                            default:
                              "Password reset is not available. Please contact your administrator.",
                          })}
                    </AlertDescription>
                  </Alert>
                  <Button
                    nativeButton={false}
                    render={
                      <a
                        href={`${props.loginPath ?? "/auth/login"}${realmQuery}`}
                      />
                    }
                  >
                    {tr("auth.reset.backToSignIn", {
                      default: "Back to sign in",
                    })}
                  </Button>
                </>
              ) : state.step === "email" ? (
                <form {...emailForm.props} className="flex flex-col gap-4">
                  <h2 className="text-center text-lg font-semibold">
                    {tr("auth.reset.title", { default: "Reset password" })}
                  </h2>
                  <p className="text-muted-foreground text-sm">
                    {tr("auth.reset.emailHint", {
                      default:
                        "Enter your email address to reset your password",
                    })}
                  </p>
                  <Control
                    label={tr("auth.reset.email", { default: "Email" })}
                    input={emailForm.input.email}
                    icon={iconFor("email")}
                  />
                  {captchaSiteKey && (
                    <TurnstileWidget
                      ref={captchaRef}
                      siteKey={captchaSiteKey}
                      onInteractive={setChallenged}
                      className="flex justify-center"
                    />
                  )}
                  <Button
                    type="submit"
                    loading={emailSubmitting && !challenged}
                    disabled={emailSubmitting}
                  >
                    {tr("auth.reset.sendCode", {
                      default: "Send verification code",
                    })}
                  </Button>
                </form>
              ) : state.step === "code" ? (
                <div className="flex flex-col gap-4">
                  <h2 className="text-center text-lg font-semibold">
                    {tr("auth.reset.title", { default: "Reset password" })}
                  </h2>
                  <Alert>
                    <Info className="size-4" />
                    <AlertDescription>
                      {tr("auth.reset.codeSent", {
                        default:
                          "We've sent a verification code to your email.",
                      })}
                    </AlertDescription>
                  </Alert>
                  <div className="flex flex-col items-center gap-2">
                    <Label htmlFor="code">
                      {tr("auth.reset.codeLabel", {
                        default: "Enter the 6-digit code",
                      })}
                    </Label>
                    <InputOTP
                      id="code"
                      maxLength={6}

                      value={code}
                      onChange={(value) => setCode(value.replace(/\D/g, ""))}
                    >
                      <InputOTPGroup>
                        <InputOTPSlot index={0} />
                        <InputOTPSlot index={1} />
                        <InputOTPSlot index={2} />
                        <InputOTPSlot index={3} />
                        <InputOTPSlot index={4} />
                        <InputOTPSlot index={5} />
                      </InputOTPGroup>
                    </InputOTP>
                  </div>
                  <Button
                    onClick={handleCodeSubmit}
                    disabled={code.length !== 6}
                  >
                    {tr("auth.reset.continue", { default: "Continue" })}
                  </Button>
                  {/* Resend calls the same gated endpoint as the first send,
                    and the token that got us here is already spent, so a
                    resend needs its own: the widget stays out of sight
                    unless Cloudflare asks something. */}
                  {captchaSiteKey && (
                    <TurnstileWidget
                      ref={captchaRef}
                      siteKey={captchaSiteKey}
                      onInteractive={setChallenged}
                      className="flex justify-center"
                    />
                  )}
                  <Button
                    variant="minimal"
                    onClick={() => void resend.run()}
                    loading={resend.loading && !challenged}
                    disabled={resend.loading}
                  >
                    {tr("auth.reset.resend", { default: "Resend code" })}
                  </Button>
                </div>
              ) : state.step === "password" ? (
                <form {...passwordForm.props} className="flex flex-col gap-4">
                  {/* Hidden identifier so password managers know which saved
                    credential the new password belongs to. Without it,
                    Safari/Chrome won't offer to update the existing entry. */}
                  {state.email && (
                    <input
                      type="text"
                      name="username"
                      autoComplete="username"
                      value={state.email}
                      readOnly
                      hidden
                    />
                  )}
                  <h2 className="text-center text-lg font-semibold">
                    {tr("auth.reset.title", { default: "Reset password" })}
                  </h2>
                  <p className="text-muted-foreground text-sm">
                    {tr("auth.reset.newPasswordHint", {
                      default: "Create your new password",
                    })}
                  </p>
                  <Control
                    label={tr("auth.reset.newPassword", {
                      default: "New password",
                    })}
                    input={passwordForm.input.password}
                    password
                    autoComplete="new-password"
                  />
                  <Control
                    label={tr("auth.reset.confirmPassword", {
                      default: "Confirm password",
                    })}
                    input={passwordForm.input.confirmPassword}
                    password
                    autoComplete="new-password"
                  />
                  <Button type="submit" loading={passwordSubmitting}>
                    {tr("auth.reset.setPassword", {
                      default: "Set new password",
                    })}
                  </Button>
                  <Button
                    type="button"
                    variant="minimal"
                    disabled={passwordSubmitting}
                    onClick={() => backToCode(null)}
                  >
                    {tr("auth.reset.back", { default: "Back" })}
                  </Button>
                </form>
              ) : (
                <>
                  <Alert>
                    <CheckCircle2 className="size-4" />
                    <AlertDescription>
                      {tr("auth.reset.success", {
                        default: "Your password has been reset successfully.",
                      })}
                    </AlertDescription>
                  </Alert>
                  <Button
                    nativeButton={false}
                    render={
                      <a
                        href={`${props.loginPath ?? "/auth/login"}${realmQuery}`}
                      />
                    }
                  >
                    {tr("auth.reset.backToSignIn", {
                      default: "Back to sign in",
                    })}
                  </Button>
                </>
              )}
            </CardContent>
          </Card>
        </AuthCardFrame>
        {props.cancelPath !== false && (
          <Button
            variant="minimal"
            nativeButton={false}
            render={<a href={props.cancelPath ?? redirect} />}
          >
            {tr("auth.reset.cancel", { default: "Cancel" })}
          </Button>
        )}
      </AuthFormColumn>
    </div>
  );
};
