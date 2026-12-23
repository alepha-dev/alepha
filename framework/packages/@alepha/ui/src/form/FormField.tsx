import * as React from "react";

void React;

import {
  createContext,
  type FocusEvent,
  type ReactNode,
  useContext,
  useMemo,
} from "react";

import { Label } from "../core/Label.tsx";
import { cn } from "../core/utils.ts";
import {
  FORM_FIELD_DESCRIPTION_INLINE_MAX,
  FormFieldDescriptionTip,
} from "./FormFieldDescriptionTip.tsx";
import {
  type FormFieldLayout,
  useFormFieldLayout,
} from "./FormFieldLayoutProvider.tsx";
import { useFormFieldNote } from "./FormFieldNoteProvider.tsx";
import { FormFieldRequiredMark } from "./FormFieldRequiredMark.tsx";
import { useFormFieldRequiredMarker } from "./FormFieldRequiredMarkerProvider.tsx";

export interface FormFieldProps {
  /**
   * `id` linked to the inner control's `htmlFor`.
   */
  id?: string;
  /**
   * Label text rendered above the control.
   */
  label?: string;
  /**
   * Helper text rendered below the control.
   */
  description?: string;
  /**
   * Error message. When set, marks descendant inputs invalid via `data-invalid`.
   */
  error?: string;
  /**
   * Show a required marker (`*`) next to the label.
   */
  required?: boolean;
  /**
   * Extra classes applied to the wrapper.
   */
  className?: string;
  /**
   * Layout variant.
   * - `"stack"` (default): label on top, control below, description under.
   * - `"row"`: settings-style: label/description on the left, control on
   *   the right. Stacks on narrow viewports.
   *
   * When omitted, falls back to the ambient `<FormFieldLayoutProvider>`.
   */
  layout?: FormFieldLayout;
  /**
   * The control needs the whole width (a text area). In the row layout it
   * then sits under its label instead of beside it; the stacked layout
   * ignores it.
   */
  wide?: boolean;
  /**
   * Called when focus leaves the field: the control and anything inside it
   * (a picker's trigger and its inline parts). `validate: "blur"` hangs on it.
   */
  onBlur?: () => void;
  /**
   * The control to wrap.
   */
  children: ReactNode;
}

/**
 * Label + description + error wrapper shared by every Control variant.
 *
 * When `error` is set, applies a red ring to any descendant `<input>`,
 * `<textarea>`, or trigger button via the `data-invalid` attribute (so we
 * don't have to thread `error` through every leaf widget).
 */
export const FormField = (props: FormFieldProps) => {
  const ambient = useFormFieldLayout();
  const layout = props.layout ?? ambient;
  // Hook first, `&&` after: `props.required && useFormFieldRequiredMarker()`
  // short-circuits, which would make this a conditional hook call.
  const requiredMarker = useFormFieldRequiredMarker();
  const note = useFormFieldNote();
  const showRequiredMarker = props.required && requiredMarker;
  const invalidClasses = props.error
    ? "[&_input]:border-danger [&_input]:focus-visible:ring-danger/30 [&_textarea]:border-danger [&_textarea]:focus-visible:ring-danger/30 [&_[role=combobox]]:border-danger"
    : "";
  const dataInvalid = props.error ? true : undefined;
  // `focusout` bubbles, so one listener on the wrapper hears every input of
  // the control; moving focus between two of its own parts is not leaving.
  const onBlur = props.onBlur
    ? (event: FocusEvent<HTMLDivElement>) => {
        const next = event.relatedTarget as Node | null;
        if (next && event.currentTarget.contains(next)) return;
        props.onBlur?.();
      }
    : undefined;

  // A description past the threshold moves behind an (i) on the label line
  // (#Q3427). It stays in the DOM, visually hidden, so the control is still
  // described by it.
  const tipped =
    !!props.label &&
    typeof props.description === "string" &&
    props.description.length > FORM_FIELD_DESCRIPTION_INLINE_MAX;
  const descriptionClass = tipped ? "sr-only" : "text-muted-foreground text-xs";
  const tip = tipped ? (
    <FormFieldDescriptionTip description={props.description as string} />
  ) : null;

  const errorId = formFieldErrorId(props.id, props.error);
  const descriptionId = formFieldDescriptionId(
    props.id,
    props.description,
    props.error,
  );
  const a11y = useMemo<FormFieldA11y>(
    () => ({
      invalid: props.error ? true : undefined,
      describedBy: errorId ?? descriptionId,
    }),
    [props.error, errorId, descriptionId],
  );
  const children = (
    <FormFieldA11yContext.Provider value={a11y}>
      {props.children}
    </FormFieldA11yContext.Provider>
  );

  if (layout === "row") {
    return (
      <div
        className={cn(
          "flex flex-col gap-3 px-4 py-3",
          !props.wide &&
            "sm:grid sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center sm:gap-6",
          invalidClasses,
          props.className,
        )}
        data-invalid={dataInvalid}
        onBlur={onBlur}
      >
        <div className="flex flex-col gap-0.5">
          {props.label && (
            <div className="flex items-center gap-1.5">
              <Label htmlFor={props.id} className="font-medium">
                <span>
                  {props.label}
                  {showRequiredMarker && <FormFieldRequiredMark />}
                </span>
              </Label>
              {tip}
            </div>
          )}
          {props.description && !props.error && (
            <p id={descriptionId} className={descriptionClass}>
              {props.description}
            </p>
          )}
          {props.error && (
            <p
              id={errorId}
              className="text-danger-text flex items-center gap-1 text-xs"
              role="alert"
            >
              <span aria-hidden>⚠</span>
              {props.error}
            </p>
          )}
          {note}
        </div>
        <div
          className={cn(
            "min-w-0",
            !props.wide && "flex justify-start sm:justify-end",
          )}
        >
          {children}
        </div>
      </div>
    );
  }

  return (
    <div
      className={cn("flex flex-col gap-1.5", invalidClasses, props.className)}
      data-invalid={dataInvalid}
      onBlur={onBlur}
    >
      {props.label && (
        <div className="flex items-center justify-between gap-2">
          <Label htmlFor={props.id}>
            <span>
              {props.label}
              {showRequiredMarker && <FormFieldRequiredMark />}
            </span>
          </Label>
          {tip}
        </div>
      )}
      {children}
      {props.description && !props.error && (
        <p id={descriptionId} className={descriptionClass}>
          {props.description}
        </p>
      )}
      {props.error && (
        <p
          id={errorId}
          className="text-danger-text flex items-center gap-1 text-xs"
          role="alert"
        >
          <span aria-hidden>⚠</span>
          {props.error}
        </p>
      )}
      {note}
    </div>
  );
};

/**
 * Id of the error element a `<FormField id={id} error>` renders.
 */
export function formFieldErrorId(
  id?: string,
  error?: string,
): string | undefined {
  return id && error ? `${id}-error` : undefined;
}

/**
 * Id of the description element a `<FormField id={id} description>` renders
 * (the description is replaced by the error when both are set).
 */
export function formFieldDescriptionId(
  id?: string,
  description?: string,
  error?: string,
): string | undefined {
  return id && description && !error ? `${id}-description` : undefined;
}

/**
 * The aria attributes a control spreads on its native element when it
 * renders its own `<FormField>` (id/error/description in hand). Widgets
 * nested under someone else's FormField use {@link useFormFieldA11y}
 * instead.
 */
export function formFieldAriaProps(props: {
  id?: string;
  error?: string;
  description?: string;
  required?: boolean;
}): {
  "aria-invalid"?: true;
  "aria-describedby"?: string;
  "aria-required"?: true;
} {
  return {
    "aria-invalid": props.error ? true : undefined,
    "aria-describedby":
      formFieldErrorId(props.id, props.error) ??
      formFieldDescriptionId(props.id, props.description, props.error),
    // The visible marker is `aria-hidden`, so without this a required field
    // announced nothing at all. It is read from the schema, never from the
    // marker flag (see `FormFieldRequiredMarkerProvider.tsx`).
    "aria-required": props.required ? true : undefined,
  };
}

export interface FormFieldA11y {
  /**
   * `true` when the surrounding FormField carries an error; mirror it
   * onto the widget's `aria-invalid`.
   */
  invalid?: true;
  /**
   * Id of the FormField's error (or description) element; mirror it
   * onto the widget's `aria-describedby`.
   */
  describedBy?: string;
}

/**
 * Context exemption: the ids and invalid state one `FormField` hands the
 * widget inside it. Every field on a page has its own.
 */
const FormFieldA11yContext = createContext<FormFieldA11y>({});

/**
 * Read the surrounding FormField's accessibility wiring. Leaf widgets
 * spread the result onto their native element so screen readers announce
 * the invalid state and the error/description text:
 *
 * ```tsx
 * const a11y = useFormFieldA11y();
 * <input aria-invalid={a11y.invalid} aria-describedby={a11y.describedBy} />
 * ```
 */
export function useFormFieldA11y(): FormFieldA11y {
  return useContext(FormFieldA11yContext);
}
