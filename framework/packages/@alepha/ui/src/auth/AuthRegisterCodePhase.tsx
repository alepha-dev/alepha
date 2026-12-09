import * as React from "react";

void React;

import type { RealmConfig } from "alepha/api/users";
import type { MfaChallenge } from "alepha/react/auth";
import { useI18n } from "alepha/react/i18n";
import { AlertCircle, Info } from "lucide-react";
import { type ReactNode, useState } from "react";

import { Alert, AlertDescription } from "../core/Alert.tsx";
import { AuthLink } from "./AuthLink.tsx";
import { AuthLoginCode } from "./AuthLoginCode.tsx";
import { AuthRegisterRealmHeader } from "./AuthRegisterRealmHeader.tsx";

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
 * from the account page.
 */
export const AuthRegisterCodePhase = (props: AuthRegisterCodePhaseProps) => {
  const { tr } = useI18n();
  // The profile step has its own heading, and the account is on its way.
  const [profile, setProfile] = useState(false);
  return (
    <>
      <AuthRegisterRealmHeader
        settings={props.realmConfig.settings}
        realmName={props.realmConfig.realmName}
      />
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
      />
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
