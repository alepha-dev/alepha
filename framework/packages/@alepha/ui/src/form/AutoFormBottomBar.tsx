import * as React from "react";

void React;

import type { ZObject } from "alepha";
import type { FormModel } from "alepha/react/form";
import { useI18n } from "alepha/react/i18n";
import { X } from "lucide-react";

import { Button } from "../core/Button.tsx";
import type { AutoFormAction, AutoFormSubmitProps } from "./AutoForm.tsx";
import { AutoFormErrorPopover } from "./AutoFormErrorPopover.tsx";
import { iconFor } from "./iconHint.tsx";
import { useFormChanges } from "./useFormChanges.ts";

export interface AutoFormBottomBarProps {
  form: FormModel<ZObject>;
  /**
   * Names a field in the list of errors (see `AutoFormErrorPopover`).
   */
  labelOf?: (path: string) => string;
  dirty?: boolean;
  loading?: boolean;
  disabled?: boolean;
  disabledIfPristine?: boolean;
  submitLabel?: string;
  submitProps?: AutoFormSubmitProps;
  noSubmit?: boolean;
  onCancel?: () => void;
  skipReset?: boolean;
  /**
   * @see AutoFormProps.showChanges
   */
  showChanges?: boolean;
  actions?: AutoFormAction[];
  /**
   * Drop the standalone chrome (border / rounded / background / padding) so
   * the bar slots into a `CardFooter`, which provides that chrome itself.
   */
  bare?: boolean;
  /**
   * The bar is the last row of a `layout="row"` card, under the row labels.
   * Its quiet buttons (Cancel, Reset, an action with no `variant`) are then
   * `outlined` rather than `minimal`: a minimal button's text sits inside its
   * own invisible padding, so it read as indented past the labels above it.
   * The outline draws the box that padding belongs to.
   */
  row?: boolean;
}

export const AutoFormBottomBar = (props: AutoFormBottomBarProps) => {
  const { tr } = useI18n();
  const changes = useFormChanges(props.form, !!props.showChanges);
  const dirty = props.showChanges ? changes > 0 : props.dirty;
  const quiet = props.row ? "outlined" : "minimal";
  return (
    <div
      className={
        props.bare
          ? "flex w-full flex-wrap items-center gap-2"
          : "bg-card flex flex-wrap items-center gap-2 rounded-md border p-2"
      }
    >
      {props.onCancel && (
        <Button
          type="button"
          variant={quiet}
          onClick={props.onCancel}
          disabled={props.disabled}
        >
          <X className="me-1 size-4" />
          {tr("autoForm.cancel", { default: "Cancel" })}
        </Button>
      )}
      {changes > 0 && (
        <>
          <span className="text-muted-foreground text-sm" role="status">
            {tr("autoForm.changes", {
              count: changes,
              default: {
                one: "{count} unsaved change",
                other: "{count} unsaved changes",
              },
            })}
          </span>
          <Button
            type="button"
            variant={quiet}
            onClick={() => props.form.reset()}
            disabled={props.disabled || props.loading}
          >
            {tr("autoForm.discard", { default: "Discard" })}
          </Button>
        </>
      )}
      {!props.skipReset && !props.showChanges && (
        <Button
          type="button"
          variant={quiet}
          onClick={() => props.form.reset()}
          disabled={props.disabled || !dirty}
        >
          {/* No icon, deliberately. The submit button next to it carries none
              (a glyph would have to be either a dated floppy disk or a tick
              that reads as "done" rather than "do it") and a bar where only
              some buttons are decorated reads as unfinished rather than as a
              hierarchy. `Button` still shows a spinner while submitting,
              which is the one icon here that carries information. */}
          {tr("autoForm.reset", { default: "Reset" })}
        </Button>
      )}
      {(changes > 0 ? undefined : props.actions)?.map((action, i) => {
        const Icon = action.icon ? iconFor(action.icon) : undefined;
        return (
          <Button
            key={i}
            type="button"
            variant={action.variant ?? quiet}
            intent={action.intent}
            onClick={() => action.onClick()}
            disabled={props.disabled || action.disabled}
          >
            {Icon && <Icon className="me-1 size-4" />}
            {action.label}
          </Button>
        );
      })}

      <div className="ms-auto flex items-center gap-2">
        <AutoFormErrorPopover form={props.form} labelOf={props.labelOf} />
        {!props.noSubmit && (
          <Button
            {...props.submitProps}
            type="submit"
            loading={props.loading}
            disabled={
              props.disabled ||
              props.submitProps?.disabled ||
              (props.disabledIfPristine && !dirty)
            }
          >
            {props.submitLabel ?? tr("autoForm.save", { default: "Save" })}
          </Button>
        )}
      </div>
    </div>
  );
};
