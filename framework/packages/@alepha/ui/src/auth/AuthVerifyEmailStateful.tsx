import * as React from "react";

void React;

import type { UserController } from "alepha/api/users";
import { useAction, useClient } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { useRouterState } from "alepha/react/router";
import type { ReactNode } from "react";

import type { VerifyEmailStep } from "./AuthVerifyEmail.tsx";
import { AuthVerifyEmailView } from "./AuthVerifyEmailView.tsx";

export interface AuthVerifyEmailStatefulProps {
  loginPath?: string;
  logo?: ReactNode;
}

export const AuthVerifyEmailStateful = (
  props: AuthVerifyEmailStatefulProps,
) => {
  const state = useRouterState();
  const { tr } = useI18n();
  const userCtrl = useClient<UserController>();

  const email = state.query.email as string | undefined;
  const token = state.query.token as string | undefined;
  const hasParams = Boolean(email && token);
  const requestKey = hasParams ? `${email}:${token}` : undefined;

  // `useAction` (never `useQuery`): `verifyEmail` is a POST mutation and must
  // not be retried or cached as a read. `onError` keeps the failure inline in
  // `AuthVerifyEmailView` rather than letting `ActionErrorToaster` duplicate it.
  const verify = useAction<[], string>(
    {
      runOnInit: hasParams,
      handler: async ({ signal }) => {
        await userCtrl.verifyEmail(
          { body: { email: email!, token: token! } },
          { request: { signal } },
        );
        return requestKey!;
      },
      onError: () => {},
    },
    [email, token, userCtrl],
  );

  let step: VerifyEmailStep;
  let error: string | null = null;
  if (!hasParams) {
    step = "error";
    error = tr("auth.verify.invalidLink", {
      default: "Invalid verification link. Email and token are required.",
    });
  } else if (verify.error) {
    step = "error";
    error =
      verify.error.message ||
      tr("auth.verify.failed", {
        default:
          "Failed to verify your email. The link may have expired or is invalid.",
      });
  } else if (verify.loading || verify.result !== requestKey) {
    step = "verifying";
  } else {
    step = "success";
  }

  return (
    <AuthVerifyEmailView
      step={step}
      error={error}
      loginPath={props.loginPath}
      logo={props.logo}
    />
  );
};
