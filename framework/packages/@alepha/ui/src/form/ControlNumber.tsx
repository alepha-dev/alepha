import * as React from "react";

void React;

import {
  type BaseInputField,
  parseField,
  useFieldValue,
  useFormState,
} from "alepha/react/form";

import { Input } from "../core/Input.tsx";
import { Slider } from "../core/Slider.tsx";
import { cn } from "../core/utils.ts";
import { FormField } from "./FormField.tsx";
import { useFormFieldLayout } from "./FormFieldLayoutProvider.tsx";
import { iconFor } from "./iconHint.tsx";
import { useFieldErrorText } from "./useFieldErrorText.ts";

export interface ControlNumberProps {
  /**
   * Bound numeric `InputField` from `useForm`.
   */
  input: BaseInputField;
  /**
   * Field label. Falls back to schema `title`.
   */
  label?: string;
  /**
   * Helper text shown below the input.
   */
  description?: string;
  /**
   * Render as a slider instead of a number input.
   */
  slider?: boolean;
  /**
   * Minimum allowed value. Falls back to schema `minimum`.
   */
  min?: number;
  /**
   * Maximum allowed value. Falls back to schema `maximum`.
   */
  max?: number;
  /**
   * Step size. Defaults to 1.
   */
  step?: number;
  /**
   * Disable the input.
   */
  disabled?: boolean;
  /**
   * Autofocus the input on mount. Ignored by the slider variant, which is not
   * a text field and has nothing to type into.
   */
  autoFocus?: boolean;
}

export const ControlNumber = (props: ControlNumberProps) => {
  const form = useFormState(props.input, ["error"]);
  const errorText = useFieldErrorText();
  const rowLayout = useFormFieldLayout() === "row";
  const [value, setValue] = useFieldValue(props.input);

  if (!props.input?.props) return null;

  const meta = parseField(props.input, {
    label: props.label,
    description: props.description,
    error: form.error,
  });
  meta.error = errorText(meta.error);

  const min = props.min ?? meta.constraints.minimum;
  const max = props.max ?? meta.constraints.maximum;

  if (props.slider) {
    const lo = min ?? 0;
    const hi = max ?? 100;
    return (
      <FormField
        onBlur={() => props.input.form?.blur(props.input.path)}
        id={meta.id}
        label={meta.label}
        description={meta.description}
        error={meta.error}
        required={meta.required}
      >
        <div className="flex items-center gap-3 py-2">
          <Slider
            id={meta.id}
            // The `<label for>` above points at the slider's root, which is
            // not the input a screen reader lands on: the thumb takes the
            // label as its own name.
            aria-label={meta.label || undefined}
            min={lo}
            max={hi}
            step={props.step ?? 1}
            disabled={props.disabled}
            value={[Number(value ?? lo)]}
            onValueChange={(v) => setValue(Array.isArray(v) ? v[0] : v)}
            className="flex-1"
          />
          <span className="text-muted-foreground w-10 text-end text-sm tabular-nums">
            {value ?? lo}
          </span>
        </div>
      </FormField>
    );
  }

  const Icon = iconFor(meta.iconHint);
  return (
    <FormField
      onBlur={() => props.input.form?.blur(props.input.path)}
      id={meta.id}
      label={meta.label}
      description={meta.description}
      error={meta.error}
      required={meta.required}
    >
      <div className={cn("relative", rowLayout && "w-full sm:w-auto")}>
        {Icon && (
          <Icon className="text-muted-foreground absolute start-3 top-1/2 size-4 -translate-y-1/2" />
        )}
        <Input
          id={meta.id}
          /*
           * Text controls carry the field name; numeric ones did not, so a number
           * rendered as `<input type="number">` with no `name` at all. Two things
           * depended on it: `AutoForm`'s scroll-to-first-error looks the field up
           * with `document.querySelector('[name="…"]')`, so it silently gave up on
           * numeric fields, and the browser cannot label an unnamed field for
           * autofill. Found while writing e2e tests against a price field that no
           * selector could reach.
           */
          name={props.input.props.name}
          type="number"
          min={min}
          max={max}
          step={props.step}
          disabled={props.disabled}
          // oxlint-disable-next-line jsx-a11y/no-autofocus -- a caller-requested autofocus, see `autoFocus` in form/Control.tsx
          autoFocus={props.autoFocus}
          value={value ?? ""}
          onChange={(e) => {
            const v = e.target.value;
            setValue(v === "" ? undefined : Number(v));
          }}
          className={cn(rowLayout && "sm:w-40", Icon && "ps-9")}
        />
      </div>
    </FormField>
  );
};
