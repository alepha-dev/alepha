import { Input } from "@alepha/ui";
import { FormField, formFieldAriaProps } from "@alepha/ui/form";
import { type BaseInputField, useFieldValue } from "alepha/react/form";
import { useI18n } from "alepha/react/i18n";
import { type KeyboardEvent, useState } from "react";

import { HexColors } from "../../../../../schemas/HexColors.ts";

export interface ThemeColorControlProps {
  input: BaseInputField;
  label: string;
}

/**
 * A colour as a swatch, which opens the browser's own picker, beside its
 * `#rrggbb`. The field only ever holds a whole colour: what is being typed
 * stays here until it is one, and leaving the field drops what is not.
 */
const ThemeColorControl = (props: ThemeColorControlProps) => {
  const { tr } = useI18n();
  const [value, setValue] = useFieldValue(props.input);
  const [draft, setDraft] = useState<string>();
  const id = props.input.props.id;
  const color = String(value ?? HexColors.BLACK);
  const error =
    draft !== undefined && !HexColors.parse(draft)
      ? tr("theme.dialog.colorInvalid")
      : undefined;

  const type = (text: string) => {
    setDraft(text);
    const parsed = HexColors.parse(text);
    // `#abc` may be the start of a longer one: it counts on leaving the field.
    if (parsed && text.trim().length > 4) setValue(parsed);
  };

  const commit = () => {
    const parsed = HexColors.parse(draft ?? "");
    if (parsed) setValue(parsed);
    setDraft(undefined);
  };

  // Enter saves the form, which would keep the colour from before.
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== "Enter") return;
    if (error) event.preventDefault();
    else commit();
  };

  return (
    <FormField id={id} label={props.label} error={error}>
      <div className="flex items-center gap-2">
        <input
          type="color"
          aria-label={tr("theme.dialog.pickColor", { args: [props.label] })}
          value={color}
          onChange={(event) => {
            setDraft(undefined);
            setValue(event.target.value);
          }}
          className="border-border focus-visible:ring-ring/50 focus-visible:border-ring size-8 shrink-0 cursor-pointer appearance-none overflow-hidden rounded-lg border bg-transparent p-0 outline-none focus-visible:ring-3 [&::-moz-color-swatch]:border-0 [&::-webkit-color-swatch]:border-0 [&::-webkit-color-swatch-wrapper]:p-0"
        />
        <Input
          id={id}
          name={props.input.props.name}
          value={draft ?? color}
          maxLength={7}
          spellCheck={false}
          autoComplete="off"
          onChange={(event) => type(event.target.value)}
          onBlur={commit}
          onKeyDown={onKeyDown}
          className="min-w-0 font-mono"
          {...formFieldAriaProps({ id, error })}
        />
      </div>
    </FormField>
  );
};

export default ThemeColorControl;
