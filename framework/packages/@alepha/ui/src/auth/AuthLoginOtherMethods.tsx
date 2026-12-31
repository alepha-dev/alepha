import * as React from "react";

void React;

import { useI18n } from "alepha/react/i18n";
import { Fingerprint, KeyRound, Mail } from "lucide-react";
import { useState } from "react";

import { Button } from "../core/Button.tsx";

export interface AuthLoginOtherMethodsProps {
  /**
   * The methods the person may switch to, from `/_auth/start`'s `others`,
   * less what this browser cannot use.
   */
  methods: Array<"password" | "code" | "passkey">;
  /**
   * The method whose switch is running (a code being sent, a passkey
   * ceremony): its button shows it.
   */
  busy?: "password" | "code" | "passkey";
  /**
   * The running switch waits for the person (a captcha to tick): its button
   * is disabled, not at work.
   */
  waiting?: boolean;
  /**
   * Switch to this method.
   */
  onPick: (method: "password" | "code" | "passkey") => void;
}

/**
 * The second step's way out: one "Use another method" link opening the
 * methods the account may also use. When the only other is the email code,
 * the link is that code: "Email me a code instead".
 */
export const AuthLoginOtherMethods = (props: AuthLoginOtherMethodsProps) => {
  const { tr } = useI18n();
  const [open, setOpen] = useState(false);

  if (props.methods.length === 0) {
    return null;
  }

  const label = (method: "password" | "code" | "passkey") =>
    method === "code"
      ? tr("auth.login.methodCode", { default: "Email me a code" })
      : method === "password"
        ? tr("auth.login.methodPassword", { default: "Use my password" })
        : tr("auth.login.methodPasskey", { default: "Use a passkey" });
  const icon = (method: "password" | "code" | "passkey") =>
    method === "code" ? (
      <Mail className="size-4" />
    ) : method === "password" ? (
      <KeyRound className="size-4" />
    ) : (
      <Fingerprint className="size-4" />
    );

  if (props.methods.length === 1 && props.methods[0] === "code") {
    return (
      <Button
        type="button"
        variant="minimal"
        size="sm"
        className="self-center"
        loading={props.busy === "code" && !props.waiting}
        disabled={props.busy === "code"}
        onClick={() => props.onPick("code")}
      >
        {tr("auth.login.codeInstead", { default: "Email me a code instead" })}
      </Button>
    );
  }

  if (!open) {
    return (
      <Button
        type="button"
        variant="minimal"
        size="sm"
        className="self-center"
        aria-expanded={false}
        onClick={() => setOpen(true)}
      >
        {tr("auth.login.otherMethod", { default: "Use another method" })}
      </Button>
    );
  }

  return (
    <div className="flex flex-col gap-2">
      {props.methods.map((method) => (
        <Button
          key={method}
          type="button"
          variant="outlined"
          loading={props.busy === method && !props.waiting}
          disabled={!!props.busy}
          onClick={() => props.onPick(method)}
        >
          {icon(method)}
          {label(method)}
        </Button>
      ))}
    </div>
  );
};
