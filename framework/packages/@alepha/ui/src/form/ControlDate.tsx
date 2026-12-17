import * as React from "react";

void React;

import { DateTimeProvider } from "alepha/datetime";
import { useInject } from "alepha/react";
import {
  type BaseInputField,
  parseField,
  useFieldValue,
  useFormState,
} from "alepha/react/form";
import { Clock } from "lucide-react";
import type { HTMLAttributes } from "react";
import type { DayPickerProps } from "react-day-picker";

import { Input } from "../core/Input.tsx";
import { cn } from "../core/utils.ts";
import { ControlDatePopover } from "./ControlDatePopover.tsx";
import { ControlMonthPopover } from "./ControlMonthPopover.tsx";
import { DATE_ONLY, parseDateOnly } from "./dateOnly.ts";
import { FormField } from "./FormField.tsx";
import { useFieldErrorText } from "./useFieldErrorText.ts";

export interface ControlDateProps {
  /**
   * Bound `InputField` from `useForm`. Stores an ISO string.
   */
  input: BaseInputField;
  /**
   * Field label. Falls back to schema `title`.
   */
  label?: string;
  /**
   * Helper text shown below the picker.
   */
  description?: string;
  /**
   * Force date-only mode regardless of schema format.
   */
  date?: boolean;
  /**
   * Force date-time mode regardless of schema format.
   */
  datetime?: boolean;
  /**
   * Force time-only mode regardless of schema format.
   */
  time?: boolean;
  /**
   * Disable the picker.
   */
  disabled?: boolean;
  /**
   * Offer a way back to empty once a date is picked.
   *
   * A calendar has no "none" cell, so without this an optional date field is
   * one-way: pick a day and there is no gesture that unsets it. Every other
   * control in the kit spells this `clearable`, so this one does too - and
   * draws it the same way, as the kit's `x` on the trigger.
   */
  clearable?: boolean;
  /**
   * Caption style. `"label"` (the default) shows the month name with
   * previous/next arrows; `"dropdown"` swaps both for month and year selects.
   *
   * Arrows are fine for a date near today and hopeless for one that is not:
   * reaching a 1988 birthday costs about 450 clicks on `<`. Pair `"dropdown"`
   * with {@link startMonth} / {@link endMonth}, or use {@link birthdate},
   * which sets both.
   */
  captionLayout?: DayPickerProps["captionLayout"];
  /**
   * First selectable month. Also bounds the year dropdown, which otherwise
   * offers a narrow range around today.
   */
  startMonth?: Date;
  /** Last selectable month. */
  endMonth?: Date;
  /**
   * The earliest value the field takes, a `Date` or an ISO string: the days
   * before it are disabled in the calendar, and with a time, a time before it
   * on its day is raised to it. Also the first month shown, unless
   * {@link startMonth} says otherwise. A date-only field compares days.
   */
  min?: Date | string;
  /**
   * The latest value the field takes, a `Date` or an ISO string: the days
   * after it are disabled, and a time after it on its day is lowered to it.
   * Also the last month shown, unless {@link endMonth} says otherwise.
   */
  max?: Date | string;
  /**
   * Shorthand for a date of birth: a year dropdown covering the last
   * {@link BIRTHDATE_YEARS} years, ending this year.
   *
   * Sugar over `captionLayout` + `startMonth` / `endMonth`, which stay
   * available for any other historical field. An explicit value for one of
   * those wins over what this sets.
   */
  birthdate?: boolean;
  /**
   * A month picker: the value is `YYYY-MM`. See `ControlMonthPopover`.
   */
  month?: boolean;
  /**
   * Forwarded to the focusable element (the time input, or the picker's
   * trigger): an `aria-label` for a field drawn without a label, a
   * `data-testid`.
   */
  inputProps?: HTMLAttributes<HTMLElement>;
}

export const ControlDate = (props: ControlDateProps) => {
  const form = useFormState(props.input, ["error"]);
  const errorText = useFieldErrorText();
  const [value, setValue] = useFieldValue(props.input);
  const dateTime = useInject(DateTimeProvider);

  if (!props.input?.props) return null;

  const meta = parseField(props.input, {
    label: props.label,
    description: props.description,
    error: form.error,
  });
  meta.error = errorText(meta.error);

  const isDateTime = props.datetime || meta.format === "date-time";
  const isTime = props.time || meta.format === "time";

  if (isTime) {
    return (
      <FormField
        onBlur={() => props.input.form?.blur(props.input.path)}
        id={meta.id}
        label={meta.label}
        description={meta.description}
        error={meta.error}
        required={meta.required}
      >
        <div className="relative">
          <button
            type="button"
            tabIndex={-1}
            aria-hidden
            disabled={props.disabled}
            className="text-muted-foreground enabled:hover:text-foreground absolute start-3 top-1/2 z-10 flex -translate-y-1/2 cursor-pointer disabled:cursor-not-allowed disabled:opacity-50"
            onClick={(e) => {
              const input =
                e.currentTarget.parentElement?.querySelector("input");
              input?.focus();
              try {
                input?.showPicker?.();
              } catch {
                // Not allowed here (no user gesture): typing still works.
              }
            }}
          >
            <Clock className="size-4" />
          </button>
          <Input
            {...props.inputProps}
            id={meta.id}
            name={props.input.props.name}
            type="time"
            className={cn(
              props.inputProps?.className,
              "ps-9 [&::-webkit-calendar-picker-indicator]:hidden",
            )}
            disabled={props.disabled}
            value={value ?? ""}
            onChange={(e) => setValue(e.target.value)}
          />
        </div>
      </FormField>
    );
  }

  if (props.month) {
    return (
      <FormField
        onBlur={() => props.input.form?.blur(props.input.path)}
        id={meta.id}
        label={meta.label}
        description={meta.description}
        error={meta.error}
        required={meta.required}
      >
        <ControlMonthPopover
          id={meta.id}
          value={value}
          disabled={props.disabled}
          clearable={props.clearable}
          triggerProps={props.inputProps}
          onChange={(v) => setValue(v)}
        />
      </FormField>
    );
  }

  const thisYear = dateTime.now().toDate().getFullYear();

  return (
    <FormField
      onBlur={() => props.input.form?.blur(props.input.path)}
      id={meta.id}
      label={meta.label}
      description={meta.description}
      error={meta.error}
      required={meta.required}
    >
      <ControlDatePopover
        id={meta.id}
        triggerProps={props.inputProps}
        value={value}
        withTime={isDateTime}
        disabled={props.disabled}
        clearable={props.clearable}
        captionLayout={
          props.captionLayout ?? (props.birthdate ? "dropdown" : undefined)
        }
        startMonth={
          props.startMonth ??
          (props.birthdate
            ? new Date(thisYear - BIRTHDATE_YEARS, 0, 1)
            : undefined)
        }
        endMonth={
          props.endMonth ??
          (props.birthdate ? new Date(thisYear, 11, 31) : undefined)
        }
        min={toBound(props.min)}
        max={toBound(props.max)}
        onChange={(v) => setValue(v)}
      />
    </FormField>
  );
};

/**
 * A bound as a `Date`. A date-only string (`YYYY-MM-DD`) is that day in local
 * time, as the field's own values are (see `dateOnly.ts`); an unreadable one
 * is no bound.
 */
const toBound = (value: Date | string | undefined): Date | undefined => {
  if (value === undefined || value === "") return undefined;
  const date =
    typeof value === "string"
      ? DATE_ONLY.test(value)
        ? parseDateOnly(value)
        : new Date(value)
      : value;
  return Number.isNaN(date.getTime()) ? undefined : date;
};

/** How many years back a `birthdate` picker offers. Covers every living
 *  person; the oldest verified human reached 122. */
const BIRTHDATE_YEARS = 120;
