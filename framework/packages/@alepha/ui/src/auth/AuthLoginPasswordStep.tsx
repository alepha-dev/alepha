import * as React from "react";

void React;

import { SchemaValidationError, z } from "alepha";
import { useForm, useFormState } from "alepha/react/form";
import { useI18n } from "alepha/react/i18n";
import { AlertCircle } from "lucide-react";
import type { ReactNode } from "react";

import { Alert, AlertDescription } from "../core/Alert.tsx";
import { Button } from "../core/Button.tsx";
import { Control } from "../form/Control.tsx";
import { AuthLink } from "./AuthLink.tsx";

export interface AuthLoginPasswordStepProps {
  /**
   * What the person typed on the email step, shown as a chip above the
   * password and handed to password managers.
   */
  identifier: string;
  /**
   * The password reset page, when the realm lets a password be reset.
   */
  resetHref?: string;
  /**
   * Back to the email step, to type another identifier.
   */
  onChange: () => void;
  /**
   * Sign in with this password. Throws a `FormValidationError` on the
   * `password` path for a refused password.
   */
  onSubmit: (password: string) => Promise<void>;
  /**
   * The other methods the account may use, under the form.
   */
  children?: ReactNode;
}

/**
 * The second step of the email-first page for an account with a password:
 * the identifier as a chip with Change, the password, and Forgot password?
 * when the realm resets one.
 */
export const AuthLoginPasswordStep = (props: AuthLoginPasswordStepProps) => {
  const { tr } = useI18n();
  const form = useForm({
    schema: z.object({
      // No policy: the server checks none on sign-in (see AuthLogin).
      password: z
        .string()
        .min(1)
        .meta({
          requiredMessage: tr("auth.login.passwordRequired", {
            default: "Enter your password",
          }),
        }),
    }),
    // Shown here: under the field, or in this step's alert.
    onError: () => {},
    handler: async (data) => props.onSubmit(data.password),
  });
  const state = useFormState(form, ["error", "loading"]);
  const error =
    state.error && !(state.error instanceof SchemaValidationError)
      ? state.error.message
      : undefined;

  return (
    <form {...form.props} className="flex flex-col gap-4">
      {error && (
        <Alert variant="destructive">
          <AlertCircle className="size-4" />
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
      <div className="bg-background flex items-center gap-2 rounded-full border py-1 pr-1 pl-3 text-sm">
        <span className="min-w-0 flex-1 truncate" data-testid="auth-identifier">
          {props.identifier}
        </span>
        <Button
          type="button"
          variant="minimal"
          size="sm"
          onClick={props.onChange}
        >
          {tr("auth.login.change", { default: "Change" })}
        </Button>
      </div>
      {/* For password managers: the account this password belongs to. */}
      <input
        type="text"
        name="username"
        autoComplete="username"
        value={props.identifier}
        readOnly
        hidden
      />
      <Control
        label={tr("auth.login.password", { default: "Password" })}
        input={form.input.password}
        password
        // oxlint-disable-next-line jsx-a11y/no-autofocus -- the step opens on the field the person came to type in
        autoFocus
      />
      <Button type="submit" loading={state.loading}>
        {tr("auth.login.submit", { default: "Sign in" })}
      </Button>
      {props.resetHref && (
        <AuthLink href={props.resetHref} className="self-center text-sm">
          {tr("auth.login.forgot", { default: "Forgot password?" })}
        </AuthLink>
      )}
      {props.children}
    </form>
  );
};
