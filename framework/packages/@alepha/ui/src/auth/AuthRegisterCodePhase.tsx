import * as React from "react";

void React;

import type { RealmConfig } from "alepha/api/users";
import { type MfaChallenge, useAuth } from "alepha/react/auth";
import { useI18n } from "alepha/react/i18n";
import { AlertCircle, Info } from "lucide-react";
import { type ReactNode, useState } from "react";

import { Alert, AlertDescription } from "../core/Alert.tsx";
import { BrandIcon } from "../core/BrandIcon.tsx";
import { Button } from "../core/Button.tsx";
import { Separator } from "../core/Separator.tsx";
import { AuthLink } from "./AuthLink.tsx";
import { AuthLoginCode } from "./AuthLoginCode.tsx";

export interface AuthRegisterCodePhaseProps {
  realmConfig: RealmConfig;
  /**
   * An upstream error to show above the email (`?error=`).
   */
  error?: string;
  message?: ReactNode;
  /**
   * An invited address: filled in, and not editable.
   */
  lockedEmail?: string;
  loginHref: string;
  /**
   * Where an OAuth sign-up lands once the provider sends the person back.
   */
  redirect: string;
  /**
   * The code passed: the account exists, or a known address signed in.
   */
  onSignedIn: () => Promise<void> | void;
  /**
   * The account owes a TOTP after the code.
   */
  onChallenge: (challenge: MfaChallenge) => void;
}

/**
 * The register page of a realm that signs in by email code: "Create your
 * account", the email, then the code, which creates the account (or signs
 * a known address in), and the profile step when the realm asks for more.
 * No password is asked, whatever else `signIn` lists: one can be added
 * from the account page. The realm's OAuth providers sit under the email
 * field, as on the sign-in page, until the code is sent.
 */
export const AuthRegisterCodePhase = (props: AuthRegisterCodePhaseProps) => {
  const { tr } = useI18n();
  const auth = useAuth();
  // The profile step has its own heading, and the account is on its way.
  const [profile, setProfile] = useState(false);
  // Past the email field, the providers are no longer the question.
  const [codeSent, setCodeSent] = useState(false);
  const externalMethods = props.realmConfig.authenticationMethods.filter(
    (m) => m.type !== "CREDENTIALS",
  );
  const showProviders = !profile && !codeSent && externalMethods.length > 0;
  return (
    <>
      {!profile && (
        <h2 className="text-center text-lg font-semibold">
          {tr("auth.register.title", { default: "Create your account" })}
        </h2>
      )}
      {props.message && (
        <Alert>
          <Info className="size-4" />
          <AlertDescription>{props.message}</AlertDescription>
        </Alert>
      )}
      {props.error && (
        <Alert variant="destructive">
          <AlertCircle className="size-4" />
          <AlertDescription>{props.error}</AlertDescription>
        </Alert>
      )}
      <AuthLoginCode
        realm={props.realmConfig.realmName}
        captchaSiteKey={props.realmConfig.captchaSiteKey}
        focusEmail={!props.lockedEmail}
        lockedEmail={props.lockedEmail}
        // An invited address is asked nothing but the code.
        sendLabel={
          props.lockedEmail
            ? undefined
            : tr("auth.login.continue", { default: "Continue" })
        }
        onSignedIn={props.onSignedIn}
        onChallenge={props.onChallenge}
        onProfileStep={setProfile}
        onCodeSent={setCodeSent}
      />
      {showProviders && (
        <>
          <div className="flex items-center gap-3">
            <Separator className="flex-1" />
            <span className="text-muted-foreground text-xs">
              {tr("auth.register.or", { default: "OR" })}
            </span>
            <Separator className="flex-1" />
          </div>
          {/* 8px apart in a group of their own, as on AuthLogin. */}
          <div className="flex flex-col gap-2">
            {externalMethods.map((method) => {
              const provider =
                method.name.charAt(0).toUpperCase() + method.name.slice(1);
              return (
                <Button
                  key={method.name}
                  variant="outlined"
                  onClick={() =>
                    auth.login(method.name as never, {
                      redirect: props.redirect,
                      realm: props.realmConfig.realmName,
                    })
                  }
                >
                  <BrandIcon provider={method.name} />
                  {tr("auth.register.continueWith", {
                    default: `Continue with ${provider}`,
                    args: [provider],
                  })}
                </Button>
              );
            })}
          </div>
        </>
      )}
      {!profile && (
        <AuthLink
          href={props.loginHref}
          className="self-center text-center text-sm"
        >
          {tr("auth.register.haveAccount", {
            default: "Already have an account?",
          })}{" "}
          {tr("auth.register.signIn", { default: "Sign in" })}
        </AuthLink>
      )}
    </>
  );
};
