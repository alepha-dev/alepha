import type { PasskeyProof, PasskeyProofKind } from "alepha/api/users";
import type { RunResult } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { type FormEvent, useState } from "react";

import { Button } from "../core/Button.tsx";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "../core/Dialog.tsx";
import { ControlPassword } from "../form/ControlPassword.tsx";
import { InputOTP, InputOTPGroup, InputOTPSlot } from "../otp/InputOTP.tsx";
import { AccountPasskeyWaiting } from "./AccountPasskeyWaiting.tsx";

export interface AccountPasskeyProofDialogProps {
  /**
   * The proof this account owes, as `GET /users/me/passkeys` says it. The
   * dialog never re-derives it. `undefined` closes the dialog.
   */
  kind?: Exclude<PasskeyProofKind, "none">;

  /**
   * What is being proved: decides the copy, and for an add with a passkey,
   * that two prompts follow one another. `change` is any other change to
   * how the account signs in (a second factor, the password).
   */
  purpose: "add" | "remove" | "change";

  /**
   * A step-up assertion from one of the account's passkeys, for `passkey`.
   */
  prove: () => Promise<RunResult<unknown>>;

  /**
   * Email a code that stands in for the assertion, for a user who lost
   * their passkey. Absent where the server takes none.
   */
  sendCode?: () => Promise<RunResult<{ sentTo: string }>>;

  /**
   * Run the write with the proof. Its error, when it fails, is shown in the
   * dialog, which stays open.
   */
  onProof: (proof: PasskeyProof) => Promise<RunResult<unknown>>;

  onClose: () => void;
}

/**
 * The proof a change to how the account signs in asks for (adding or
 * removing a passkey, turning two-factor on, removing the password): the
 * current password, or a confirmation with a passkey the account already
 * holds, or a code sent to its email where `sendCode` is given. An account
 * that owes nothing never opens it. A dismissed prompt closes nothing and writes
 * nothing.
 */
export const AccountPasskeyProofDialog = (
  props: AccountPasskeyProofDialogProps,
) => {
  const { tr } = useI18n();
  const [currentPassword, setCurrentPassword] = useState("");
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  // The browser's passkey prompt is open: the dialog says what it waits for.
  const [awaitingPasskey, setAwaitingPasskey] = useState(false);
  const [sentTo, setSentTo] = useState<string>();
  const [code, setCode] = useState("");
  const byCode = props.kind === "passkey" && sentTo !== undefined;

  const close = () => {
    setCurrentPassword("");
    setSentTo(undefined);
    setCode("");
    setError(undefined);
    props.onClose();
  };

  const fail = (error: unknown) =>
    setError(error instanceof Error ? error.message : undefined);

  const sendCode = async () => {
    setBusy(true);
    setError(undefined);
    try {
      const sent = await props.sendCode!();
      if (sent.ok) {
        setCode("");
        setSentTo(sent.value.sentTo);
      } else if (sent.reason === "error") {
        fail(sent.error);
      }
    } finally {
      setBusy(false);
    }
  };

  const finish = async (proof: PasskeyProof) => {
    const result = await props.onProof(proof);
    if (result.ok) {
      close();
    } else if (result.reason === "error") {
      fail(result.error);
    }
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    try {
      if (props.kind === "password") {
        await finish({ currentPassword });
        return;
      }
      if (byCode) {
        await finish({ emailCode: code });
        return;
      }
      setAwaitingPasskey(true);
      const assertion = await props
        .prove()
        .finally(() => setAwaitingPasskey(false));
      if (assertion.ok) {
        await finish({
          assertion: assertion.value as PasskeyProof["assertion"],
        });
      } else if (assertion.reason === "error") {
        fail(assertion.error);
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={!!props.kind} onOpenChange={(open) => !open && close()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>
            {tr("account.passkeys.proofTitle", {
              default: "Confirm it is you",
            })}
          </DialogTitle>
        </DialogHeader>
        <form onSubmit={submit} className="flex flex-col gap-4">
          <span className="text-muted-foreground text-sm">
            {props.kind === "password"
              ? tr("account.passkeys.proofPassword", {
                  default: "Enter your current password to continue.",
                })
              : byCode
                ? tr("account.passkeys.proofCodeSent", {
                    default: "We sent a code to $1.",
                    args: [sentTo],
                  })
                : props.purpose === "add"
                  ? tr("account.passkeys.proofPasskeyAdd", {
                      default:
                        "Confirm with a passkey you already have. Your browser then asks you to create the new one: two prompts, one after the other.",
                    })
                  : tr("account.passkeys.proofPasskey", {
                      default: "Confirm with a passkey you already have.",
                    })}
          </span>
          {byCode ? (
            <InputOTP
              maxLength={6}
              aria-label={tr("account.passkeys.proofCodeLabel", {
                default: "Code",
              })}
              value={code}
              disabled={busy}
              onChange={setCode}
            >
              <InputOTPGroup>
                {[0, 1, 2, 3, 4, 5].map((index) => (
                  <InputOTPSlot key={index} index={index} />
                ))}
              </InputOTPGroup>
            </InputOTP>
          ) : null}
          {props.kind === "password" ? (
            <ControlPassword
              id="passkeyProofPassword"
              label={tr("account.password.current", {
                default: "Current password",
              })}
              value={currentPassword}
              onChange={setCurrentPassword}
              error={error}
              autoComplete="current-password"
            />
          ) : error ? (
            <span className="text-danger text-sm" role="alert">
              {error}
            </span>
          ) : null}
          {awaitingPasskey ? (
            <AccountPasskeyWaiting>
              {tr("account.passkeys.proofWaiting", {
                default: "Confirm with your passkey to continue.",
              })}
            </AccountPasskeyWaiting>
          ) : null}
          {props.kind === "passkey" && props.sendCode ? (
            <Button
              type="button"
              variant="link"
              size="sm"
              className="self-start px-0"
              onClick={() => void sendCode()}
              disabled={busy}
            >
              {byCode
                ? tr("account.passkeys.proofCodeResend", {
                    default: "Send a new code",
                  })
                : tr("account.passkeys.proofCodeSend", {
                    default: "Lost your passkey? Get a code by email",
                  })}
            </Button>
          ) : null}
          <DialogFooter>
            <Button
              type="button"
              variant="minimal"
              onClick={() => close()}
              disabled={busy}
            >
              {tr("account.passkeys.cancel", { default: "Cancel" })}
            </Button>
            <Button
              type="submit"
              loading={busy}
              disabled={byCode && code.length !== 6}
            >
              {tr("account.passkeys.proofContinue", { default: "Continue" })}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
};
