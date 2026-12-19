import { useI18n } from "alepha/react/i18n";
import {
  type KeyboardEvent,
  type ReactNode,
  useId,
  useRef,
  useState,
} from "react";

import { Button } from "./Button.tsx";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "./Dialog.tsx";
import { cn } from "./utils.ts";

export interface ChoiceDialogOption<T extends string = string> {
  /**
   * Unique key identifying this choice (for example `"create"` or `"borrow"`).
   */
  value: T;
  /**
   * Short heading shown on the choice card.
   */
  title: string;
  /**
   * Brief explanation of this path, shown beneath the title.
   */
  description?: string;
  /**
   * Optional leading icon rendered inside the choice card.
   */
  icon?: ReactNode;
  /**
   * Optional badge or count rendered beside the title.
   */
  badge?: ReactNode;
  /**
   * Disables selecting this choice (for example when the caller lacks
   * permission for this path).
   */
  disabled?: boolean;
  /**
   * Optional short explanation rendered inside the card while disabled.
   */
  disabledReason?: string;
  /**
   * Body content rendered below the choice cards when this choice is active.
   */
  content: ReactNode;
  /**
   * Optional custom footer rendered in place of the default Cancel / Confirm
   * footer while this choice is active.
   */
  footer?: ReactNode;
  /**
   * Optional confirm button label for this choice, overriding `confirmLabel`.
   */
  confirmLabel?: string;
  /**
   * Disables the default confirm button while this choice is active (for
   * example when required fields are empty or invalid).
   */
  confirmDisabled?: boolean;
  /**
   * Optional `data-testid` applied to this choice's radio card button.
   */
  testId?: string;
}

export interface ChoiceDialogProps<T extends string = string> {
  /**
   * Controls whether the dialog is open.
   */
  open: boolean;
  /**
   * Called when the dialog opens or closes. Ignored while `loading` is true.
   */
  onOpenChange: (open: boolean) => void;
  /**
   * Dialog heading.
   */
  title: string;
  /**
   * Optional subtitle explaining the two paths.
   */
  description?: string;
  /**
   * The two mutually exclusive choices presented at the top of the dialog.
   */
  choices: readonly [ChoiceDialogOption<T>, ChoiceDialogOption<T>];
  /**
   * Controlled active choice key. Omit to let the dialog manage selection.
   */
  value?: T;
  /**
   * Initial active choice key in uncontrolled mode. Falls back to the first
   * enabled choice when omitted or disabled.
   */
  defaultValue?: T;
  /**
   * Called whenever the user switches between choices.
   */
  onValueChange?: (value: T) => void;
  /**
   * Accessible label for the two-choice radiogroup. Defaults to `title`.
   */
  choicesLabel?: string;
  /**
   * Called when the default confirm button is clicked for the active choice.
   * Omit when each choice supplies its own `footer`.
   */
  onConfirm?: (choice: T) => void | Promise<void>;
  /**
   * Default confirm button label when `onConfirm` is provided.
   */
  confirmLabel?: string;
  /**
   * Default cancel button label. Defaults to `"Cancel"`.
   */
  cancelLabel?: string;
  /**
   * Shows a busy spinner on the confirm button and blocks dismissal while work
   * is in flight.
   */
  loading?: boolean;
  /**
   * Optional `data-testid` applied to `DialogContent`.
   */
  dialogTestId?: string;
  /**
   * Optional class name applied to `DialogContent`. Defaults to `sm:max-w-lg`.
   */
  contentClassName?: string;
}

/**
 * Reusable modal dialog for presenting two mutually exclusive paths (such as
 * "Create new" vs "Pick existing") with an accessible two-card radio selector
 * at the top and the active choice's body beneath it.
 *
 * Automatically selects the first enabled choice when one path is disabled by
 * permissions, supports keyboard arrow navigation across the two cards, and
 * uses the kit's surface tokens (`bg-card`, `bg-hover`, `bg-hover-weak`) for
 * light and dark parity.
 */
export const ChoiceDialog = <T extends string = string>(
  props: ChoiceDialogProps<T>,
) => {
  const { tr } = useI18n();
  const groupId = useId();
  const cardRefs = useRef<Array<HTMLButtonElement | null>>([null, null]);

  const firstEnabled =
    props.choices.find((choice) => !choice.disabled)?.value ??
    props.choices[0].value;
  const [internalValue, setInternalValue] = useState<T>(
    props.defaultValue ?? firstEnabled,
  );

  const requestedValue = props.value ?? internalValue;
  const requestedChoice = props.choices.find(
    (choice) => choice.value === requestedValue,
  );
  const activeChoice =
    requestedChoice && !requestedChoice.disabled
      ? requestedChoice
      : (props.choices.find((choice) => !choice.disabled) ?? props.choices[0]);

  const selectChoice = (next: T) => {
    if (props.loading) return;
    if (props.value === undefined) {
      setInternalValue(next);
    }
    props.onValueChange?.(next);
  };

  const handleCardKeyDown = (
    index: number,
    event: KeyboardEvent<HTMLButtonElement>,
  ) => {
    if (
      event.key !== "ArrowRight" &&
      event.key !== "ArrowLeft" &&
      event.key !== "ArrowDown" &&
      event.key !== "ArrowUp"
    ) {
      return;
    }
    event.preventDefault();
    const otherIndex = index === 0 ? 1 : 0;
    const other = props.choices[otherIndex];
    if (!other || other.disabled) return;
    selectChoice(other.value);
    cardRefs.current[otherIndex]?.focus();
  };

  const busy = Boolean(props.loading);
  const activeCardId = `${groupId}-choice-${activeChoice.value}`;

  return (
    <Dialog
      open={props.open}
      onOpenChange={(next) => {
        if (!next && busy) return;
        props.onOpenChange(next);
      }}
    >
      <DialogContent
        data-testid={props.dialogTestId ?? "choice-dialog"}
        showCloseButton={!busy}
        className={cn("sm:max-w-lg", props.contentClassName)}
      >
        <DialogHeader>
          <DialogTitle>{props.title}</DialogTitle>
          {props.description ? (
            <DialogDescription>{props.description}</DialogDescription>
          ) : null}
        </DialogHeader>

        <div
          role="radiogroup"
          aria-label={props.choicesLabel ?? props.title}
          data-slot="choice-dialog-options"
          className="grid grid-cols-1 gap-2.5 sm:grid-cols-2"
        >
          {props.choices.map((choice, index) => {
            const selected = choice.value === activeChoice.value;
            const disabled = Boolean(choice.disabled) || busy;
            const cardId = `${groupId}-choice-${choice.value}`;
            return (
              <button
                key={choice.value}
                ref={(el) => {
                  cardRefs.current[index] = el;
                }}
                id={cardId}
                type="button"
                role="radio"
                aria-checked={selected}
                aria-disabled={disabled || undefined}
                disabled={disabled}
                tabIndex={selected ? 0 : -1}
                data-slot="choice-dialog-option"
                data-selected={selected ? "true" : undefined}
                data-testid={
                  choice.testId ?? `choice-dialog-option-${choice.value}`
                }
                onClick={() => {
                  if (!choice.disabled) {
                    selectChoice(choice.value);
                  }
                }}
                onKeyDown={(event) => handleCardKeyDown(index, event)}
                className={cn(
                  "focus-visible:ring-ring/50 group flex cursor-pointer flex-col items-start gap-1.5 rounded-lg border p-3 text-left transition-colors outline-none focus-visible:ring-3 disabled:cursor-not-allowed disabled:opacity-50",
                  selected
                    ? "border-primary bg-hover ring-primary/25 ring-1"
                    : "border-border bg-card hover:bg-hover-weak",
                )}
              >
                <span className="flex w-full items-center gap-2">
                  {choice.icon ? (
                    <span
                      className={cn(
                        "inline-flex size-7 shrink-0 items-center justify-center rounded-md transition-colors",
                        selected
                          ? "bg-primary/15 text-primary"
                          : "bg-muted text-muted-foreground",
                      )}
                      aria-hidden="true"
                    >
                      {choice.icon}
                    </span>
                  ) : null}
                  <span
                    className={cn(
                      "min-w-0 flex-1 text-sm leading-snug",
                      selected ? "font-semibold" : "font-medium",
                    )}
                  >
                    {choice.title}
                  </span>
                  {choice.badge ? (
                    <span className="shrink-0">{choice.badge}</span>
                  ) : null}
                </span>
                {choice.description ? (
                  <span className="text-muted-foreground text-xs leading-relaxed">
                    {choice.description}
                  </span>
                ) : null}
                {choice.disabled && choice.disabledReason ? (
                  <span className="text-muted-foreground text-[11px] italic">
                    {choice.disabledReason}
                  </span>
                ) : null}
              </button>
            );
          })}
        </div>

        <div
          role="region"
          aria-labelledby={activeCardId}
          data-slot="choice-dialog-panel"
          data-choice={activeChoice.value}
          className="min-w-0"
        >
          {activeChoice.content}
        </div>

        {activeChoice.footer !== undefined ? (
          <DialogFooter>{activeChoice.footer}</DialogFooter>
        ) : props.onConfirm ? (
          <DialogFooter>
            <Button
              type="button"
              variant="outlined"
              disabled={busy}
              onClick={() => props.onOpenChange(false)}
            >
              {props.cancelLabel ??
                tr("useDialog.cancel", { default: "Cancel" })}
            </Button>
            <Button
              type="button"
              loading={busy}
              disabled={
                Boolean(activeChoice.disabled) ||
                Boolean(activeChoice.confirmDisabled)
              }
              data-testid="choice-dialog-confirm"
              onClick={() => void props.onConfirm?.(activeChoice.value)}
            >
              {activeChoice.confirmLabel ??
                props.confirmLabel ??
                tr("useDialog.confirm", { default: "Confirm" })}
            </Button>
          </DialogFooter>
        ) : null}
      </DialogContent>
    </Dialog>
  );
};
