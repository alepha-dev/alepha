import type {
  MyIdentityController,
  MyPasswordController,
  PasskeyProof,
  PasskeyProofKind,
} from "alepha/api/users";
import { type RunResult, useAction, useClient } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { type FormEvent, useState } from "react";

import { ACCOUNT_PASSKEYS_KEY } from "../auth/usePasskey.ts";
import { Button } from "../core/Button.tsx";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "../core/Dialog.tsx";
import { useToast } from "../core/useToast.tsx";
import { ControlPassword } from "../form/ControlPassword.tsx";
import { AccountPasskeyWaiting } from "./AccountPasskeyWaiting.tsx";

export interface AccountPasswordDialogProps {
  open: boolean;

  /**
   * Whether the account already has a `credentials` identity. Decides both
   * the copy and, critically, which endpoint is called.
   */
  hasPassword: boolean;

  onOpenChange: (open: boolean) => void;

  /**
   * The proof the account owes, as `GET /users/me/passkeys` says it. Read
   * for a first password only: an account with no password and a usable
   * passkey confirms with that passkey before the password is set.
   */
  proof?: PasskeyProofKind;

  /**
   * A step-up assertion from one of the account's passkeys
   * (`usePasskey().prove`), for an account whose proof is `passkey`.
   */
  prove?: () => Promise<RunResult<unknown>>;

  /**
   * The password is temporary and must be replaced before the app can be
   * used: the dialog explains why, has no Cancel button and refuses every
   * close request. Only a successful change dismisses it.
   */
  required?: boolean;

  /**
   * Called after a successful change so the caller can refresh its identity
   * list: setting a first password creates one.
   */
  onDone?: () => void | Promise<void>;
}

/**
 * Set a first password, or change an existing one.
 *
 * ⚠️ **These are two different endpoints and must stay so.**
 * `setMyFirstPassword` takes the new password and, from an account that holds
 * a usable passkey, a confirmation with it; an account with neither has
 * nothing to prove knowledge of. Reusing it
 * to *change* a password would make any unattended signed-in browser a full
 * account takeover.
 *
 * `changeMyPassword` verifies the current password and revokes every other
 * session: the usual reason to change a password is believing someone else
 * has it, and leaving their session alive would accomplish nothing. It
 * reports how many it ended, which is why the toast can say so rather than
 * leave the person wondering about their phone.
 */
export const AccountPasswordDialog = (props: AccountPasswordDialogProps) => {
  const passwordApi = useClient<MyPasswordController>();
  const identityApi = useClient<MyIdentityController>();
  const toaster = useToast();
  const { tr } = useI18n();
  const confirmsWithPasskey =
    !props.hasPassword && props.proof === "passkey" && !!props.prove;

  const [currentPassword, setCurrentPassword] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  // The browser's passkey prompt is open: the dialog says what it waits for.
  const [awaitingPasskey, setAwaitingPasskey] = useState(false);

  const reset = () => {
    setCurrentPassword("");
    setPassword("");
    setConfirmPassword("");
  };

  const close = () => {
    reset();
    props.onOpenChange(false);
  };

  // The realm's password policy and the wrong-current-password refusal both
  // arrive as errors whose message is worth showing verbatim: the app's
  // ActionErrorToaster shows it.
  const save = useAction<[]>(
    {
      handler: async () => {
        if (props.hasPassword) {
          const { otherSessionsRevoked } = await passwordApi.changeMyPassword({
            body: { currentPassword, newPassword: password },
          });
          toaster.success(
            otherSessionsRevoked > 0
              ? tr("account.password.changedWithSessions", {
                  count: otherSessionsRevoked,
                  default: {
                    one: "Password changed - {count} other session signed out",
                    other:
                      "Password changed - {count} other sessions signed out",
                  },
                })
              : tr("account.password.changed", { default: "Password changed" }),
          );
        } else {
          let proof: PasskeyProof | undefined;
          if (confirmsWithPasskey) {
            // A dismissed prompt sets nothing; a failed one is reported by
            // the passkey action itself.
            setAwaitingPasskey(true);
            const assertion = await props.prove!().finally(() =>
              setAwaitingPasskey(false),
            );
            if (!assertion.ok) {
              return;
            }
            proof = { assertion: assertion.value as PasskeyProof["assertion"] };
          }
          await identityApi.setMyFirstPassword({ body: { password, proof } });
          toaster.success(
            tr("account.password.set", { default: "Password set" }),
          );
        }
        await props.onDone?.();
        close();
      },
      // The passkey list carries the proof the next change asks for, and a
      // first password turns it into the password.
      invalidates: [ACCOUNT_PASSKEYS_KEY],
    },
    [
      currentPassword,
      password,
      props.hasPassword,
      props.onDone,
      props.onOpenChange,
      confirmsWithPasskey,
      props.prove,
    ],
  );
  const submitting = save.loading;

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (password !== confirmPassword) {
      toaster.error(
        tr("account.password.mismatch", {
          default: "The two passwords do not match",
        }),
      );
      return;
    }
    void save.run();
  };

  const title = props.hasPassword
    ? tr("account.password.change", { default: "Change password" })
    : tr("account.password.setTitle", { default: "Set a password" });

  return (
    <Dialog
      open={props.open}
      // A required change refuses Escape and outside clicks: `open` stays
      // true, so ignoring the request leaves them nothing to do.
      onOpenChange={(next) => !next && !props.required && close()}
    >
      <DialogContent showCloseButton={!props.required}>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
        </DialogHeader>
        <form onSubmit={submit} className="flex flex-col gap-4">
          <span className="text-muted-foreground text-sm">
            {props.required
              ? tr("account.password.requiredDescription", {
                  default:
                    "Your password was set by an administrator. Choose your own to continue. Every other device will be signed out.",
                })
              : props.hasPassword
                ? tr("account.password.changeDescription", {
                    default: "Every other device will be signed out.",
                  })
                : confirmsWithPasskey
                  ? tr("account.password.setDescriptionPasskey", {
                      default:
                        "You will be able to sign in with your password as well as your existing method. Your browser asks you to confirm with a passkey first.",
                    })
                  : tr("account.password.setDescription", {
                      default:
                        "You will be able to sign in with your password as well as your existing method.",
                    })}
          </span>
          {props.hasPassword ? (
            <ControlPassword
              id="currentPassword"
              label={tr("account.password.current", {
                default: "Current password",
              })}
              value={currentPassword}
              onChange={setCurrentPassword}
              autoComplete="current-password"
              required
            />
          ) : null}
          <ControlPassword
            id="newPassword"
            label={tr("account.password.new", { default: "New password" })}
            value={password}
            onChange={setPassword}
            autoComplete="new-password"
            required
          />
          <ControlPassword
            id="confirmPassword"
            label={tr("account.password.confirm", {
              default: "Confirm new password",
            })}
            value={confirmPassword}
            onChange={setConfirmPassword}
            autoComplete="new-password"
            required
          />
          {awaitingPasskey ? (
            <AccountPasskeyWaiting>
              {tr("account.password.passkeyWaiting", {
                default: "Confirm with your passkey to set the password.",
              })}
            </AccountPasskeyWaiting>
          ) : null}
          <DialogFooter>
            {props.required ? null : (
              <Button type="button" variant="minimal" onClick={close}>
                {tr("account.password.cancel", { default: "Cancel" })}
              </Button>
            )}
            <Button type="submit" loading={submitting}>
              {title}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
};
