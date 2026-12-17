import * as React from "react";

void React;

import { useI18n } from "alepha/react/i18n";

import { Button } from "./Button.tsx";
import { CopyButton } from "./CopyButton.tsx";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "./Dialog.tsx";

export interface SecretRevealItem {
  /**
   * Label displayed above the value (for example, `"Username"` or `"Password"`).
   */
  label: string;
  /**
   * Secret value displayed in monospace and copied by the row's button.
   */
  value: string;
  /**
   * Accessible label for this row's copy button.
   */
  copyLabel?: string;
  /**
   * Optional `data-testid` applied to this row's `<code>` element.
   */
  testId?: string;
}

export interface SecretRevealDialogProps {
  /**
   * Single secret to show, or `null` / `undefined` when closed. Mutually
   * exclusive with `items`.
   */
  secret?: string | null;
  /**
   * Multiple labeled rows to reveal (such as a username and password pair).
   */
  items?: SecretRevealItem[];
  /**
   * Explicit open state. Defaults to `secret != null || Boolean(items?.length)`.
   */
  open?: boolean;
  /**
   * Dialog heading.
   */
  title: string;
  /**
   * Explanatory warning shown below the heading.
   */
  description?: string;
  /**
   * Accessible label for the copy button in single-secret mode.
   */
  copyLabel?: string;
  /**
   * Accessible label while the copy button is in its copied state.
   */
  copiedLabel?: string;
  /**
   * Show a tooltip on the copy button.
   */
  copyTooltip?: boolean | string;
  /**
   * Optional success toast message shown after copying.
   */
  copiedMessage?: string;
  /**
   * Error toast message shown when copying fails (`true` to show the
   * underlying error message, a custom string, or `false` to stay silent).
   * Defaults to `"Could not copy"`.
   */
  copyErrorMessage?: string | boolean;
  /**
   * Label for the primary close button. Defaults to `"Done"`.
   */
  doneLabel?: string;
  /**
   * Whether clicking outside or pressing Escape closes the dialog.
   * Set to `false` for one-time secrets that must not be dismissed by accident.
   *
   * @default true
   */
  dismissible?: boolean;
  /**
   * Optional `data-testid` on the `DialogContent` element.
   */
  dialogTestId?: string;
  /**
   * Optional `data-testid` on the single-secret `<code>` element.
   */
  secretTestId?: string;
  /**
   * Optional class name applied to `DialogContent`.
   */
  contentClassName?: string;
  /**
   * Called when the dialog closes.
   */
  onClose: () => void;
}

/**
 * Modal dialog for one-time secret reveals (API keys, webhook signing secrets,
 * generated credentials). Supports a single `secret` or multiple labeled
 * `items`, built on {@link CopyButton}, with optional `dismissible={false}` to
 * prevent closing via Escape or backdrop clicks.
 */
export const SecretRevealDialog = (props: SecretRevealDialogProps) => {
  const { tr } = useI18n();
  const dismissible = props.dismissible !== false;
  const open =
    props.open ?? (props.secret != null || Boolean(props.items?.length));
  const errorMessage =
    props.copyErrorMessage === false
      ? undefined
      : (props.copyErrorMessage ??
        tr("clipboard.copyFailed", { default: "Could not copy" }));

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next && dismissible) {
          props.onClose();
        }
      }}
    >
      <DialogContent
        className={props.contentClassName}
        data-testid={props.dialogTestId}
        showCloseButton={dismissible}
      >
        <DialogHeader>
          <DialogTitle>{props.title}</DialogTitle>
          {props.description ? (
            <DialogDescription>{props.description}</DialogDescription>
          ) : null}
        </DialogHeader>

        {props.items?.length ? (
          <div className="flex flex-col gap-3">
            {props.items.map((item) => (
              <div key={item.label} className="flex flex-col gap-1">
                <span className="text-muted-foreground text-xs">
                  {item.label}
                </span>
                <div className="flex items-center gap-2">
                  <code
                    data-testid={item.testId}
                    className="bg-muted grow overflow-x-auto rounded px-2 py-1 font-mono text-xs"
                  >
                    {item.value}
                  </code>
                  <CopyButton
                    value={item.value}
                    size="sm"
                    variant="outlined"
                    label={item.copyLabel ?? props.copyLabel}
                    copiedLabel={props.copiedLabel}
                    tooltip={props.copyTooltip}
                    copiedMessage={props.copiedMessage}
                    errorMessage={errorMessage}
                    iconClassName="size-4"
                  />
                </div>
              </div>
            ))}
          </div>
        ) : props.secret != null ? (
          <div className="flex items-start gap-2">
            <code
              data-testid={props.secretTestId}
              className="bg-muted min-w-0 flex-1 rounded-md p-3 font-mono text-xs leading-relaxed break-all"
            >
              {props.secret}
            </code>
            <CopyButton
              value={props.secret}
              variant="outlined"
              size="sm"
              className="h-9 w-9 shrink-0 p-0"
              label={props.copyLabel}
              copiedLabel={props.copiedLabel}
              tooltip={props.copyTooltip}
              copiedMessage={props.copiedMessage}
              errorMessage={errorMessage}
            />
          </div>
        ) : null}

        <DialogFooter>
          <Button type="button" onClick={props.onClose}>
            {props.doneLabel ?? tr("secretReveal.done", { default: "Done" })}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};
