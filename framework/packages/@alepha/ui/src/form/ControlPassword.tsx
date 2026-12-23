import { useI18n } from "alepha/react/i18n";
import { Eye, EyeOff } from "lucide-react";
import { type HTMLAttributes, useState } from "react";

import { Button } from "../core/Button.tsx";
import { Input } from "../core/Input.tsx";
import { Textarea } from "../core/Textarea.tsx";
import { cn } from "../core/utils.ts";
import { FormField, formFieldAriaProps } from "./FormField.tsx";
import { useFormFieldLayout } from "./FormFieldLayoutProvider.tsx";
import type { IconComponent } from "./iconHint.tsx";

export interface ControlPasswordProps {
  id?: string;
  name?: string;
  label?: string;
  description?: string;
  error?: string;
  required?: boolean;
  disabled?: boolean;
  autoComplete?: string;
  autoFocus?: boolean;
  minLength?: number;
  maxLength?: number;
  inputProps?: HTMLAttributes<HTMLElement>;
  icon?: IconComponent;
  placeholder?: string;
  /**
   * A masked textarea instead of an input, for a secret of several lines: an
   * `<input>` drops the line breaks of what is pasted into it.
   */
  multiline?: boolean;
  /**
   * Visible lines of a `multiline` field.
   */
  rows?: number;
  value: string;
  onChange: (v: string) => void;
  /**
   * Called when focus leaves the field.
   */
  onBlur?: () => void;
}

/**
 * Masked password field with a reveal toggle.
 *
 * Lives outside `Control` so a hand-built form (a dialog that is not driven by
 * a schema) gets the same field the schema path renders, rather than pairing a
 * bare `<Input type="password">` with no way to check what was typed.
 */
export const ControlPassword = (props: ControlPasswordProps) => {
  const { tr } = useI18n();
  const rowLayout = useFormFieldLayout() === "row";
  const [reveal, setReveal] = useState(false);
  const Icon = props.icon;
  const shared = {
    ...props.inputProps,
    ...formFieldAriaProps({
      id: props.id,
      error: props.error,
      description: props.description,
    }),
    id: props.id,
    name: props.name,
    autoFocus: props.autoFocus,
    disabled: props.disabled,
    required: props.required,
    minLength: props.minLength,
    maxLength: props.maxLength,
    placeholder: props.placeholder,
    value: props.value,
  };
  return (
    <FormField
      wide={props.multiline}
      onBlur={props.onBlur}
      id={props.id}
      label={props.label}
      description={props.description}
      error={props.error}
      required={props.required}
    >
      <div
        className={cn(
          "relative",
          rowLayout && (props.multiline ? "w-full" : "w-full sm:w-64"),
        )}
      >
        {Icon && (
          <Icon
            className={cn(
              "text-muted-foreground pointer-events-none absolute start-3 size-4",
              props.multiline ? "top-3" : "top-1/2 -translate-y-1/2",
            )}
          />
        )}
        {props.multiline ? (
          <Textarea
            {...shared}
            rows={props.rows ?? 4}
            autoComplete={props.autoComplete ?? "off"}
            // A browser may send what it spell-checks to a server.
            spellCheck={false}
            autoCapitalize="none"
            autoCorrect="off"
            onChange={(e) => props.onChange(e.target.value)}
            className={cn(
              "pe-9 font-mono",
              Icon && "ps-9",
              !reveal && "[-webkit-text-security:disc]",
              props.inputProps?.className,
            )}
          />
        ) : (
          <Input
            {...shared}
            type={reveal ? "text" : "password"}
            autoComplete={props.autoComplete ?? "current-password"}
            onChange={(e) => props.onChange(e.target.value)}
            className={[
              props.inputProps?.className,
              Icon ? "pe-9 ps-9" : "pe-9",
            ]
              .filter(Boolean)
              .join(" ")}
          />
        )}
        {/*
         * Centred with `inset-y-0 my-auto`, never `top-1/2 -translate-y-1/2`:
         * Button's press nudge (`active:translate-y-px`) writes the same
         * `--tw-translate-y`, so while pressed `-50%` became `1px` and the
         * button slid down by half its height (#Q2219).
         */}
        <Button
          type="button"
          variant="minimal"
          size="icon"
          disabled={props.disabled}
          onClick={() => setReveal((r) => !r)}
          aria-label={
            reveal
              ? tr("controlPassword.hide", { default: "Hide password" })
              : tr("controlPassword.show", { default: "Show password" })
          }
          className={cn(
            "text-muted-foreground hover:text-foreground absolute end-1 size-7",
            props.multiline ? "top-1" : "inset-y-0 my-auto",
          )}
        >
          {reveal ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
        </Button>
      </div>
    </FormField>
  );
};
