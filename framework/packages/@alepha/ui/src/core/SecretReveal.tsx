import * as React from "react";

void React;

import { useI18n } from "alepha/react/i18n";
import { AlertCircle } from "lucide-react";

import { Alert, AlertDescription } from "./Alert.tsx";
import { Button } from "./Button.tsx";
import { CopyButton } from "./CopyButton.tsx";

export interface SecretRevealProps {
  /**
   * The freshly minted secret value to display.
   */
  secret: string;
  /**
   * Explanatory message shown above the secret.
   */
  title: string;
  /**
   * Accessible label for the copy button. Defaults to `"Copy"`.
   */
  copyLabel?: string;
  /**
   * Label for the dismiss button. Defaults to `"Done"`.
   */
  doneLabel?: string;
  /**
   * Optional success toast shown after the copy resolves.
   */
  copiedMessage?: string;
  /**
   * Called when the user dismisses the panel.
   */
  onDismiss: () => void;
  /**
   * Optional `data-testid` applied to the `<code>` element.
   */
  testId?: string;
  className?: string;
}

/**
 * Inline alert panel for a one-time credential reveal: displays the secret in
 * monospace with a {@link CopyButton} and an explicit dismiss action.
 *
 * Credentials are stored hashed on the server, so dismissing this panel is
 * irreversible; use an explicit button rather than a subtle close icon.
 */
export const SecretReveal = (props: SecretRevealProps) => {
  const { tr } = useI18n();

  return (
    <Alert className={props.className}>
      <AlertCircle />
      <AlertDescription className="flex flex-col gap-2">
        <span>{props.title}</span>
        <div className="flex items-center gap-2">
          <code
            data-testid={props.testId}
            className="bg-muted grow overflow-x-auto rounded px-2 py-1 font-mono text-xs"
          >
            {props.secret}
          </code>
          <CopyButton
            value={props.secret}
            size="sm"
            variant="outlined"
            label={props.copyLabel}
            copiedMessage={props.copiedMessage}
            errorMessage={true}
            iconClassName="size-4"
          />
          <Button size="sm" onClick={props.onDismiss}>
            {props.doneLabel ?? tr("secretReveal.done", { default: "Done" })}
          </Button>
        </div>
      </AlertDescription>
    </Alert>
  );
};
