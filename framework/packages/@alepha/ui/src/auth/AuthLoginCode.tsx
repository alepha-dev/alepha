import * as React from "react";

void React;

import { z } from "alepha";
import {
  type MfaChallenge,
  MfaRequiredError,
  type ProfileRequired,
  ProfileRequiredError,
  useAuth,
} from "alepha/react/auth";
import { useForm, useFormState } from "alepha/react/form";
import { useI18n } from "alepha/react/i18n";
import { HttpError } from "alepha/server";
import { AlertCircle, Mail } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";

import { Alert, AlertDescription } from "../core/Alert.tsx";
import { Button } from "../core/Button.tsx";
import { Control } from "../form/Control.tsx";
import { InputOTP, InputOTPGroup, InputOTPSlot } from "../otp/InputOTP.tsx";
import { AuthCodeProfileStep } from "./AuthCodeProfileStep.tsx";
import {
  TurnstileWidget,
  type TurnstileWidgetHandle,
} from "./TurnstileWidget.tsx";
import { useSignInErrorMessage } from "./useSignInErrorMessage.ts";

export interface AuthLoginCodeProps {
  /**
   * The realm to sign into, for multi-realm setups.
   */
  realm?: string;
  /**
   * The captcha widget's site key, when the realm requires a captcha: the
   * send step then waits for a solved challenge.
   */
  captchaSiteKey?: string;
  /**
   * Focus the email field on mount.
   */
  focusEmail?: boolean;
  /**
   * Pre-fill the email field and stop it being edited: an invited address.
   */
  lockedEmail?: string;
  /**
   * The send button's label. Defaults to "Send me a code".
   */
  sendLabel?: string;
  /**
   * Told when the profile step (the realm's other fields, after the code)
   * opens or closes: the page around it may drop its own heading.
   */
  onProfileStep?: (shown: boolean) => void;
  /**
   * Told when the step moves past its email field (the code is sent) or
   * back to it, so a page can hide what belongs to the email field only.
   */
  onCodeSent?: (sent: boolean) => void;
  /**
   * Called once the code has been accepted and the session exists.
   */
  onSignedIn: () => void | Promise<void>;
  /**
   * Called when the account owes a TOTP after the code: the page shows its
   * second-factor step.
   */
  onChallenge: (challenge: MfaChallenge) => void;
  /**
   * A code already sent (by `/_auth/start`): the step opens on its boxes,
   * with this masked address and cooldown, and sends nothing itself.
   */
  started?: { sentTo: string; cooldown: number };
  /**
   * "Use another email" leads here instead of this step's own email field:
   * the email-first page's identifier step.
   */
  onBack?: () => void;
  /**
   * Under the code: the other methods the account may use.
   */
  children?: ReactNode;
}

/**
 * Sign in by email code: the address (and the captcha, when the realm asks
 * for one), then the six-digit code mailed to it, with a resend counted down
 * from the server's cooldown and a way back to another address.
 *
 * The same screen signs up: an address with no account gets one with its
 * first code, where the realm allows it. Nothing here says whether an
 * address has an account, and a refused code reads the same whatever the
 * reason (wrong, expired, used): it always points to Resend.
 */
export const AuthLoginCode = (props: AuthLoginCodeProps) => {
  const auth = useAuth();
  const { tr } = useI18n();
  const signInErrorMessage = useSignInErrorMessage();

  const [sentTo, setSentTo] = useState<string | undefined>(
    props.started?.sentTo,
  );
  const [cooldown, setCooldown] = useState(props.started?.cooldown ?? 0);
  const [code, setCode] = useState("");
  const [error, setError] = useState<string>();
  const [verifying, setVerifying] = useState(false);
  const [resending, setResending] = useState(false);
  // The code proved an address with no account, on a realm that asks for
  // more before creating one: the profile step.
  const [profile, setProfile] = useState<ProfileRequired>();
  const captchaRef = useRef<TurnstileWidgetHandle | null>(null);
  // Turnstile waits for the visitor's click: the button that waits for its
  // token is disabled then, not at work.
  const [challenged, setChallenged] = useState(false);

  const onCodeSent = props.onCodeSent;
  useEffect(() => {
    onCodeSent?.(sentTo !== undefined);
  }, [sentTo, onCodeSent]);

  // One tick a second while a resend has to wait.
  useEffect(() => {
    if (cooldown <= 0) return;
    const timer = setTimeout(() => setCooldown((it) => it - 1), 1000);
    return () => clearTimeout(timer);
  }, [cooldown]);

  /**
   * What a failed send or resend says. A 4xx is the server speaking to the
   * person (a captcha to solve, too many codes asked for) and never about an
   * account; anything else is ours.
   */
  const sendError = (err: unknown): string => {
    const message = signInErrorMessage(err);
    if (message) {
      return message;
    }
    console.error("Sending a sign-in code failed:", err);
    return tr("auth.login.codeSendFailed", {
      default: "Could not send a code. Try again in a moment.",
    });
  };

  const emailForm = useForm({
    schema: z.object({
      email: z.email().meta({
        requiredMessage: tr("auth.login.emailRequired", {
          default: "Enter your email address",
        }),
      }),
    }),
    initialValues: props.lockedEmail ? { email: props.lockedEmail } : undefined,
    // Shown in this step's own alert.
    onError: () => {},
    handler: async (data) => {
      setError(undefined);
      try {
        // The locked address wins: a disabled field is presentation only.
        const email = props.lockedEmail ?? data.email.trim();
        const sent = await auth.sendSignInCode(email, {
          // The widget's token, or the next one once Turnstile is done.
          captchaToken: props.captchaSiteKey
            ? await captchaRef.current?.token()
            : undefined,
          realm: props.realm,
        });
        setSentTo(sent.sentTo);
        setCooldown(sent.cooldown);
        setCode("");
      } catch (err) {
        setError(sendError(err));
      } finally {
        // A captcha token is single-use.
        captchaRef.current?.reset();
      }
    },
  });
  const emailState = useFormState(emailForm, ["loading"]);

  const verify = async (value: string) => {
    setVerifying(true);
    setError(undefined);
    try {
      await auth.loginCode(value, { realm: props.realm });
      await props.onSignedIn();
    } catch (err) {
      setCode("");
      if (err instanceof MfaRequiredError) {
        props.onChallenge(err.data);
        return;
      }
      if (err instanceof ProfileRequiredError) {
        setProfile(err.data);
        props.onProfileStep?.(true);
        return;
      }
      if (err instanceof HttpError && err.status === 401) {
        setError(
          tr("auth.login.codeInvalid", {
            default:
              "That code did not work. Check it, or use Resend to get a new one.",
          }),
        );
      } else {
        console.error("Code sign-in failed:", err);
        setError(
          tr("auth.login.error", {
            default: "Something went wrong. Please try again.",
          }),
        );
      }
    } finally {
      setVerifying(false);
    }
  };

  const resend = async () => {
    setResending(true);
    setError(undefined);
    try {
      const sent = await auth.resendSignInCode({ realm: props.realm });
      setSentTo(sent.sentTo);
      setCooldown(sent.cooldown);
    } catch (err) {
      setError(sendError(err));
    } finally {
      setResending(false);
    }
  };

  const alert = error ? (
    <Alert variant="destructive">
      <AlertCircle className="size-4" />
      <AlertDescription>{error}</AlertDescription>
    </Alert>
  ) : null;

  const restart = () => {
    setProfile(undefined);
    props.onProfileStep?.(false);
    if (props.onBack) {
      props.onBack();
      return;
    }
    setSentTo(undefined);
    setCode("");
    setError(undefined);
  };

  if (profile) {
    return (
      <AuthCodeProfileStep
        profile={profile}
        realm={props.realm}
        onDone={props.onSignedIn}
        onRestart={restart}
      />
    );
  }

  if (!sentTo) {
    return (
      <form {...emailForm.props} className="flex flex-col gap-4">
        {alert}
        <Control
          label={tr("auth.login.email", { default: "Email" })}
          input={emailForm.input.email}
          icon={Mail}
          autoComplete="email"
          disabled={!!props.lockedEmail}
          // oxlint-disable-next-line jsx-a11y/no-autofocus -- a caller-requested autofocus, see `autoFocus` in form/Control.tsx
          autoFocus={props.focusEmail}
        />
        {props.captchaSiteKey && (
          <TurnstileWidget
            ref={captchaRef}
            siteKey={props.captchaSiteKey}
            onInteractive={setChallenged}
            className="flex justify-center"
          />
        )}
        <Button
          type="submit"
          loading={emailState.loading && !challenged}
          disabled={emailState.loading}
        >
          {props.sendLabel ??
            tr("auth.login.codeSend", { default: "Send me a code" })}
        </Button>
      </form>
    );
  }

  return (
    <div className="flex flex-col gap-4">
      <p className="text-muted-foreground text-center text-sm">
        {tr("auth.login.codeSentTo", {
          default: `We sent a code to ${sentTo}.`,
          args: [sentTo],
        })}
      </p>
      {alert}
      <div className="flex justify-center">
        <InputOTP
          maxLength={6}
          aria-label={tr("auth.login.codeLabel", { default: "Sign-in code" })}
          value={code}
          disabled={verifying}
          // oxlint-disable-next-line jsx-a11y/no-autofocus -- the step opens on the field the person came to type in
          autoFocus
          onChange={(value: string) => {
            setCode(value);
            // The sixth digit submits, as on the second-factor step.
            if (value.length === 6) {
              void verify(value);
            }
          }}
        >
          <InputOTPGroup>
            {[0, 1, 2, 3, 4, 5].map((index) => (
              <InputOTPSlot key={index} index={index} />
            ))}
          </InputOTPGroup>
        </InputOTP>
      </div>
      <Button
        type="button"
        loading={verifying}
        disabled={code.length !== 6}
        onClick={() => void verify(code)}
      >
        {tr("auth.login.submit", { default: "Sign in" })}
      </Button>
      <div className="flex flex-wrap items-center justify-center gap-2">
        <Button
          type="button"
          variant="minimal"
          size="sm"
          loading={resending}
          disabled={cooldown > 0 || verifying}
          onClick={() => void resend()}
        >
          {cooldown > 0
            ? tr("auth.login.codeResendIn", {
                default: `Resend (in ${cooldown} s)`,
                args: [String(cooldown)],
              })
            : tr("auth.login.codeResend", { default: "Resend" })}
        </Button>
        <Button
          type="button"
          variant="minimal"
          size="sm"
          disabled={verifying}
          onClick={() => {
            if (props.onBack) {
              props.onBack();
              return;
            }
            setSentTo(undefined);
            setCode("");
            setError(undefined);
          }}
        >
          {tr("auth.login.codeOtherEmail", { default: "Use another email" })}
        </Button>
      </div>
      {props.children}
    </div>
  );
};
