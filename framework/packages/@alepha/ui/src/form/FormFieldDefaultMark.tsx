import * as React from "react";

void React;

import { useI18n } from "alepha/react/i18n";

export interface FormFieldDefaultMarkProps {
  /**
   * The field's label, which names the button.
   */
  label: string;
  /**
   * The default as the field would show it. Absent for a value that is not to
   * be shown, or that has no words.
   */
  text?: string;
  /**
   * The default is an empty field.
   */
  empty?: boolean;
  disabled?: boolean;
  onReset: () => void;
}

/**
 * Says that a field differs from its default, what the default is, and offers
 * to go back to it.
 */
export const FormFieldDefaultMark = (props: FormFieldDefaultMarkProps) => {
  const { tr } = useI18n();
  return (
    <div
      data-slot="form-field-default"
      className="text-muted-foreground flex min-w-0 items-center gap-1.5 text-xs"
    >
      <span aria-hidden className="bg-primary size-1.5 shrink-0 rounded-full" />
      <span className="truncate">
        {props.empty
          ? tr("fieldDefault.empty", { default: "Not set by default" })
          : props.text
            ? tr("fieldDefault.value", {
                default: "Default $1",
                args: [props.text],
              })
            : tr("fieldDefault.differs", { default: "Not the default" })}
      </span>
      {!props.disabled && (
        <button
          type="button"
          onClick={props.onReset}
          aria-label={tr("fieldDefault.useNamed", {
            default: "Use default for $1",
            args: [props.label],
          })}
          className="text-foreground shrink-0 rounded-sm underline-offset-2 hover:underline"
        >
          {tr("fieldDefault.use", { default: "Use default" })}
        </button>
      )}
    </div>
  );
};
