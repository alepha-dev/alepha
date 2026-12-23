import * as React from "react";

void React;

import { useI18n } from "alepha/react/i18n";
import { useEffect, useRef, useState } from "react";

import { Input } from "../core/Input.tsx";
import { cn } from "../core/utils.ts";
import { ControlSelectCombobox } from "./ControlSelectCombobox.tsx";
import {
  bestUnitStep,
  type ControlUnit,
  type ControlUnitStep,
  controlUnitSteps,
  unitStepLabel,
} from "./controlUnits.ts";
import { useFormFieldA11y } from "./FormField.tsx";
import { useFormFieldLayout } from "./FormFieldLayoutProvider.tsx";

export interface ControlNumberUnitProps {
  id?: string;
  name?: string;
  /**
   * The field's label, which names the unit's list.
   */
  label?: string;
  /**
   * What `value` is counted in.
   */
  unit: ControlUnit;
  /**
   * Bounds of `value`, in the stored unit.
   */
  min?: number;
  max?: number;
  disabled?: boolean;
  autoFocus?: boolean;
  /**
   * The stored number, or `undefined` when empty.
   */
  value: unknown;
  onChange: (value: number | undefined) => void;
}

/**
 * An amount and its unit, over a number stored in milliseconds, seconds or
 * bytes. What is typed is kept as typed: the unit is picked from the value
 * when it arrives, never while a person is typing it.
 */
export const ControlNumberUnit = (props: ControlNumberUnitProps) => {
  const { tr } = useI18n();
  const a11y = useFormFieldA11y();
  const rowLayout = useFormFieldLayout() === "row";
  const [step, setStep] = useState(() => bestUnitStep(props.unit, props.value));
  const [text, setText] = useState(() => amountText(props.value, step));

  // The last value this field wrote. Any other one came from outside (a
  // reset, a default put back), and is shown in the unit that suits it.
  const written = useRef(props.value);
  useEffect(() => {
    if (props.value === written.current) return;
    written.current = props.value;
    const next =
      typeof props.value === "number"
        ? bestUnitStep(props.unit, props.value)
        : step;
    setStep(next);
    setText(amountText(props.value, next));
  }, [props.value, props.unit, step]);

  const write = (nextText: string, nextStep: ControlUnitStep) => {
    setText(nextText);
    setStep(nextStep);
    const amount = Number(nextText);
    const value =
      nextText.trim() === "" || !Number.isFinite(amount)
        ? undefined
        : Math.round(amount * nextStep.factor);
    if (value === written.current) return;
    written.current = value;
    props.onChange(value);
  };

  const steps = controlUnitSteps(props.unit);
  const amount = text === "" ? undefined : Number(text);

  return (
    <div className={cn("flex gap-2", rowLayout && "w-full sm:w-auto")}>
      <Input
        id={props.id}
        name={props.name}
        type="number"
        inputMode="decimal"
        step="any"
        min={props.min === undefined ? undefined : props.min / step.factor}
        max={props.max === undefined ? undefined : props.max / step.factor}
        disabled={props.disabled}
        // oxlint-disable-next-line jsx-a11y/no-autofocus -- a caller-requested autofocus, see `autoFocus` in form/Control.tsx
        autoFocus={props.autoFocus}
        aria-invalid={a11y.invalid}
        aria-describedby={a11y.describedBy}
        value={text}
        onChange={(e) => write(e.target.value, step)}
        className={cn(
          "min-w-0 flex-1",
          rowLayout && "sm:flex-none",
          // Room for the digits: 10000000 bytes is a whole number of no
          // larger unit, and cut short it reads as another amount.
          rowLayout && (text.length > 6 ? "sm:w-36" : "sm:w-24"),
        )}
      />
      <div className="w-28 shrink-0">
        <ControlSelectCombobox
          label={tr("controlNumber.unit", {
            default: "$1, unit",
            args: [props.label ?? ""],
          })}
          data={steps.map((it) => ({
            value: it.id,
            label: unitStepLabel(it, amount, tr),
          }))}
          loading={false}
          multi={false}
          searchable={false}
          disabled={props.disabled}
          value={step.id}
          onChange={(id) => {
            const next = steps.find((it) => it.id === id);
            if (next) write(text, next);
          }}
          coerce={(id) => id}
          triggerClassName="w-full"
          triggerProps={{
            "aria-label": tr("controlNumber.unit", {
              default: "$1, unit",
              args: [props.label ?? ""],
            }),
          }}
        />
      </div>
    </div>
  );
};

const amountText = (value: unknown, step: ControlUnitStep): string =>
  typeof value === "number" ? String(value / step.factor) : "";
