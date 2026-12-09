import * as React from "react";

void React;

import { SchemaValidationError, z } from "alepha";
import { type ProfileRequired, useAuth } from "alepha/react/auth";
import { FormValidationError, useForm, useFormState } from "alepha/react/form";
import { useI18n } from "alepha/react/i18n";
import { HttpError } from "alepha/server";
import { AlertCircle } from "lucide-react";
import { useState } from "react";

import { Alert, AlertDescription } from "../core/Alert.tsx";
import { Button } from "../core/Button.tsx";
import { Control } from "../form/Control.tsx";
import { iconFor } from "../form/iconHint.tsx";

export interface AuthCodeProfileStepProps {
  /**
   * What the server asked after the code: the proven email and the fields.
   */
  profile: ProfileRequired;
  realm?: string;
  /**
   * The account exists and the session is set.
   */
  onDone: () => Promise<void> | void;
  /**
   * Back to the start, once the proof of the code has expired.
   */
  onRestart: () => void;
}

/**
 * The step after the code on a realm that asks for more than the email:
 * the proven email as a chip, then the fields. A required username reads
 * "Complete your profile" with no Skip; optional names only read "What
 * should we call you?" with Continue and Skip, which creates the account
 * as it is.
 */
export const AuthCodeProfileStep = (props: AuthCodeProfileStepProps) => {
  const auth = useAuth();
  const { tr } = useI18n();
  const fields = props.profile.fields;
  const askUsername = fields.username === "required";
  const names = fields.firstNameLastName;
  const required = askUsername || names === "required";
  const [expired, setExpired] = useState(false);
  const [skipping, setSkipping] = useState(false);
  const [skipError, setSkipError] = useState<string>();

  const complete = async (profile: {
    username?: string;
    firstName?: string;
    lastName?: string;
  }) => {
    try {
      await auth.completeCodeSignUp(profile, { realm: props.realm });
    } catch (err) {
      if (err instanceof HttpError && err.status === 401) {
        setExpired(true);
        return;
      }
      if (
        err instanceof HttpError &&
        (err.status === 409 || err.status === 400) &&
        askUsername
      ) {
        throw new FormValidationError({
          message: err.message,
          path: "/username",
        });
      }
      throw err;
    }
    await props.onDone();
  };

  const nameField = (requirement: "required" | "optional" | undefined) =>
    requirement === "required"
      ? z.text({ trim: true, maxLength: 100 })
      : z.text({ trim: true, maxLength: 100 }).optional();

  const form = useForm({
    schema: z.object({
      ...(askUsername
        ? {
            username: z.text({ trim: true }).meta({
              requiredMessage: tr("auth.profile.usernameRequired", {
                default: "Choose a username",
              }),
            }),
          }
        : {}),
      ...(names
        ? { firstName: nameField(names), lastName: nameField(names) }
        : {}),
    }),
    // Shown under the field, or in this step's alert.
    onError: () => {},
    handler: async (values) => {
      // The schema is built per realm: read every field as maybe absent.
      const data = values as {
        username?: string;
        firstName?: string;
        lastName?: string;
      };
      await complete({
        username: data.username || undefined,
        firstName: data.firstName || undefined,
        lastName: data.lastName || undefined,
      });
    },
  });
  const state = useFormState(form, ["error", "loading"]);
  const error =
    state.error && !(state.error instanceof SchemaValidationError)
      ? state.error.message
      : undefined;

  const skip = async () => {
    setSkipping(true);
    setSkipError(undefined);
    try {
      await complete({});
    } catch (err) {
      setSkipError(
        err instanceof HttpError && err.status < 500
          ? err.message
          : tr("auth.login.error", {
              default: "Something went wrong. Please try again.",
            }),
      );
    } finally {
      setSkipping(false);
    }
  };

  if (expired) {
    return (
      <div className="flex flex-col gap-4">
        <Alert variant="destructive">
          <AlertCircle className="size-4" />
          <AlertDescription>
            {tr("auth.profile.expired", {
              default: "This step has expired. Start again with a new code.",
            })}
          </AlertDescription>
        </Alert>
        <Button type="button" onClick={props.onRestart}>
          {tr("auth.profile.restart", { default: "Start again" })}
        </Button>
      </div>
    );
  }

  return (
    <form {...form.props} className="flex flex-col gap-4">
      <h2 className="text-center text-lg font-semibold">
        {required
          ? tr("auth.profile.completeTitle", {
              default: "Complete your profile",
            })
          : tr("auth.profile.nameTitle", {
              default: "What should we call you?",
            })}
      </h2>
      {(error || skipError) && (
        <Alert variant="destructive">
          <AlertCircle className="size-4" />
          <AlertDescription>{error || skipError}</AlertDescription>
        </Alert>
      )}
      {/* The verified address, as the sign-in page's password step shows
          its identifier: Change starts again from the email. */}
      <div className="bg-background flex items-center gap-2 rounded-full border py-1 pr-1 pl-3 text-sm">
        <span className="min-w-0 flex-1 truncate" data-testid="auth-identifier">
          {props.profile.email}
        </span>
        <Button
          type="button"
          variant="minimal"
          size="sm"
          onClick={props.onRestart}
        >
          {tr("auth.login.change", { default: "Change" })}
        </Button>
      </div>
      {askUsername && form.input.username && (
        <Control
          label={tr("auth.register.username", { default: "Username" })}
          input={form.input.username}
          icon={iconFor("user")}
          autoComplete="username"
          // oxlint-disable-next-line jsx-a11y/no-autofocus -- the step opens on the field the person came to fill
          autoFocus
        />
      )}
      {names && form.input.firstName && form.input.lastName && (
        <div className="grid grid-cols-2 gap-3">
          <Control
            label={tr("auth.register.firstName", { default: "First name" })}
            input={form.input.firstName}
            icon={null}
            autoComplete="given-name"
            // oxlint-disable-next-line jsx-a11y/no-autofocus -- the step opens on the field the person came to fill
            autoFocus={!askUsername}
          />
          <Control
            label={tr("auth.register.lastName", { default: "Last name" })}
            input={form.input.lastName}
            icon={null}
            autoComplete="family-name"
          />
        </div>
      )}
      <Button type="submit" loading={state.loading} disabled={skipping}>
        {tr("auth.login.continue", { default: "Continue" })}
      </Button>
      {!required && (
        <Button
          type="button"
          variant="minimal"
          loading={skipping}
          disabled={state.loading}
          onClick={() => void skip()}
        >
          {tr("auth.profile.skip", { default: "Skip" })}
        </Button>
      )}
    </form>
  );
};
